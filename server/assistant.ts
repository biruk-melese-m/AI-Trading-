import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { AI_CONFIG, isGeminiConfigured, type ModelPricing } from './config.ts';
import { getPool } from './db.ts';
import { computePerformanceMetrics, computeTradeResult, type TradeAnalyticsRow } from './calculations.ts';
import { GeminiNotConfiguredError, logAiUsage, withGeminiRetry } from './ai.ts';
import { ingestKnowledgeDocument, retrieveRelevantChunks } from './rag.ts';

function getClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new GeminiNotConfiguredError();
  }
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function extractTokens(interaction: unknown): {
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
} {
  if (!interaction || typeof interaction !== 'object') {
    return { tokensIn: 0, tokensOut: 0, totalTokens: 0 };
  }
  const obj = interaction as Record<string, unknown>;
  const usage = (obj.usage ?? obj.usageMetadata ?? obj.usage_metadata) as
    | Record<string, unknown>
    | undefined;
  if (!usage || typeof usage !== 'object') {
    return { tokensIn: 0, tokensOut: 0, totalTokens: 0 };
  }
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  const tokensIn = num(
    usage.input_tokens ?? usage.total_input_tokens ?? usage.promptTokenCount ?? usage.prompt_token_count
  );
  const tokensOut = num(
    usage.output_tokens ??
      usage.total_output_tokens ??
      usage.candidatesTokenCount ??
      usage.candidates_token_count
  );
  const totalTokens = num(usage.total_tokens ?? usage.totalTokenCount) || tokensIn + tokensOut;
  return { tokensIn, tokensOut, totalTokens };
}

export interface ExtractedPrinciple {
  exact_quote: string;
  timestamp: string | null;
  category: string;
  extraction_method: 'gemini_verbatim' | 'deterministic_verbatim';
}

/**
 * Strips SRT/VTT cue headers cleanly while preserving readable timestamp tags inline
 * so verbatim quotes keep their exact original wording and optional timestamp.
 */
export function normalizeTranscriptText(raw: string, fileName?: string): string {
  const lower = (fileName || '').toLowerCase();
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  if (lower.endsWith('.srt') || lower.endsWith('.vtt')) {
    const blocks = normalized.replace(/^WEBVTT[^\n]*\n+/i, '').split(/\n{2,}/);
    const out: string[] = [];
    for (const block of blocks) {
      const lines = block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) continue;
      let ts = '';
      const textLines: string[] = [];
      for (const line of lines) {
        if (/^\d+$/.test(line) && !ts && textLines.length === 0) continue;
        const tsMatch = line.match(/^(\d{2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->/);
        if (tsMatch) {
          ts = tsMatch[1].replace(',', '.').replace(/\.\d{3}$/, '');
          continue;
        }
        textLines.push(line.replace(/<[^>]+>/g, '').trim());
      }
      if (textLines.length > 0) {
        const joined = textLines.join(' ').trim();
        out.push(ts ? `[${ts}] ${joined}` : joined);
      }
    }
    return out.join('\n').trim();
  }

  return normalized;
}

/**
 * Deterministic verbatim extractor used as a truthful fallback when GEMINI_API_KEY
 * is not set. Never paraphrases or invents — selects exact sentences containing
 * core rule/definition/principle language directly from the transcript text.
 */
function extractDeterministicVerbatim(text: string): ExtractedPrinciple[] {
  const signalRegex =
    /\b(must|never|always|rule|only when|requires?|invalidat|confirm|liquidity|fair value gap|fvg|order block|breaker|mitigation|market structure|mss|bos|displacement|killzone|premium|discount|dealing range|ote|draw on liquidity|sell-side|buy-side|bsl|ssl|stop loss|target|entry|smt)\b/i;

  const lines = text
    .split(/\n+/)
    .flatMap((line) => {
      const tsMatch = line.match(/^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$/);
      const ts = tsMatch ? tsMatch[1] : null;
      const body = tsMatch ? tsMatch[2] : line;
      return body
        .split(/(?<=[.!?])\s+/)
        .map((s) => ({ ts, sentence: s.trim() }))
        .filter((x) => x.sentence.length >= 25 && x.sentence.length <= 500);
    });

  const seen = new Set<string>();
  const results: ExtractedPrinciple[] = [];

  for (const item of lines) {
    if (!signalRegex.test(item.sentence)) continue;
    const key = item.sentence.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      exact_quote: item.sentence,
      timestamp: item.ts,
      category: 'Core Principle',
      extraction_method: 'deterministic_verbatim',
    });
    if (results.length >= 25) break;
  }

  return results;
}

const verbatimSchema = z.object({
  principles: z.array(
    z.object({
      exact_quote: z.string().min(10),
      timestamp: z.string().nullable(),
      category: z.string(),
    })
  ),
});

const verbatimJsonSchema = {
  type: 'object',
  properties: {
    principles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          exact_quote: {
            type: 'string',
            description: 'Exact verbatim quote copied character-for-character from the transcript.',
          },
          timestamp: { type: ['string', 'null'] },
          category: { type: 'string' },
        },
        required: ['exact_quote', 'timestamp', 'category'],
      },
    },
  },
  required: ['principles'],
};

/**
 * Extracts core principles verbatim from a transcript.
 * When GEMINI_API_KEY is configured, calls Gemini and verifies each returned quote
 * literally exists inside the normalized transcript (zero paraphrasing/hallucination).
 * Otherwise falls back transparently to deterministic verbatim extraction.
 */
export async function extractVerbatimCorePrinciples(params: {
  transcriptText: string;
  modelOverride?: string;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{
  principles: ExtractedPrinciple[];
  method: 'gemini_verbatim' | 'deterministic_verbatim';
  warning: string | null;
}> {
  const text = params.transcriptText.trim();
  if (!text) {
    return { principles: [], method: 'deterministic_verbatim', warning: null };
  }

  if (!isGeminiConfigured()) {
    return {
      principles: extractDeterministicVerbatim(text),
      method: 'deterministic_verbatim',
      warning:
        'Extracted verbatim rule sentences deterministically because GEMINI_API_KEY is not configured in the server environment.',
    };
  }

  const ai = getClient();
  const modelId = params.modelOverride?.trim() || AI_CONFIG.learningModel;
  const startedAt = Date.now();
  const excerpt = text.slice(0, 40_000);

  try {
    const interaction = await ai.interactions.create({
      model: modelId,
      system_instruction: [
        'Extract ONLY the core trading principles, rules, definitions, and conditions directly from the provided transcript.',
        'STRICT VERBATIM RULE: Every exact_quote MUST be copied character-for-character as it appears in the transcript. DO NOT paraphrase, rewrite, summarize, improve grammar, or add outside concepts.',
        'If a line begins with a timestamp like [00:12:30], store that timestamp in the timestamp field and omit the bracketed timestamp prefix from exact_quote.',
        'Return up to 30 of the highest-signal exact quotes.',
        'Respond strictly with valid JSON matching the requested schema.',
      ].join('\n'),
      input: `Transcript:\n${excerpt}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: verbatimJsonSchema,
      },
    });

    const latencyMs = Date.now() - startedAt;
    const { tokensIn, tokensOut, totalTokens } = extractTokens(interaction);
    const raw = interaction.output_text?.trim();
    if (!raw) throw new Error('Empty verbatim extraction response from Gemini.');

    const parsed = verbatimSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error('Verbatim extraction output failed schema validation.');

    // Verify quotes literally occur in the source transcript (case/whitespace-normalized)
    const haystack = excerpt.replace(/\s+/g, ' ').toLowerCase();
    const verified: ExtractedPrinciple[] = [];
    for (const p of parsed.data.principles) {
      const needle = p.exact_quote.replace(/\s+/g, ' ').trim().toLowerCase();
      if (needle.length >= 10 && haystack.includes(needle)) {
        verified.push({
          exact_quote: p.exact_quote.trim(),
          timestamp: p.timestamp,
          category: p.category.trim() || 'Core Principle',
          extraction_method: 'gemini_verbatim',
        });
      }
    }

    await logAiUsage({
      requestType: 'learning_assistant',
      modelId,
      tokensIn,
      tokensOut,
      totalTokens,
      latencyMs,
      status: 'success',
      customPricing: params.customPricing,
    });

    if (verified.length === 0) {
      return {
        principles: extractDeterministicVerbatim(text),
        method: 'deterministic_verbatim',
        warning:
          'Gemini quotes did not pass exact verbatim substring verification; showing deterministic verbatim sentences from the transcript.',
      };
    }

    return { principles: verified, method: 'gemini_verbatim', warning: null };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    await logAiUsage({
      requestType: 'learning_assistant',
      modelId,
      tokensIn: 0,
      tokensOut: 0,
      totalTokens: 0,
      latencyMs,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
      customPricing: params.customPricing,
    });
    return {
      principles: extractDeterministicVerbatim(text),
      method: 'deterministic_verbatim',
      warning: `Gemini extraction failed (${err instanceof Error ? err.message : 'error'}); fell back to deterministic verbatim extraction.`,
    };
  }
}

// --- Full-Site Gemini Action Assistant (Function Calling) ---

export interface ExecutedToolAction {
  name: string;
  summary: string;
  ok: boolean;
  data?: unknown;
}

const assistantTools = [
  {
    type: 'function' as const,
    name: 'get_performance_summary',
    description: 'Fetch live trading KPIs (net P&L, net R, win rate, profit factor, drawdown, counts) from PostgreSQL.',
    parameters: {
      type: 'object',
      properties: {
        period: { type: 'string', enum: ['30D', '90D', 'YTD', 'ALL'] },
      },
      required: ['period'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_recent_trades',
    description: 'List recent trades from the PostgreSQL trading journal.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of trades to return (1-20).' },
      },
      required: ['limit'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_recent_analyses',
    description: 'List recent saved immutable AI market analyses.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Number of analyses to return (1-20).' },
      },
      required: ['limit'],
    },
  },
  {
    type: 'function' as const,
    name: 'log_journal_trade',
    description: 'Create a real trade execution entry in the PostgreSQL trading journal with deterministic R-multiple and USD P&L math.',
    parameters: {
      type: 'object',
      properties: {
        instrument_id: { type: 'string', description: 'Symbol e.g. NQ, MNQ, ES, MES' },
        direction: { type: 'string', enum: ['LONG', 'SHORT'] },
        execution_status: { type: 'string', enum: ['TAKEN', 'SKIPPED', 'MISSED', 'CANCELLED'] },
        actual_entry: { type: 'number' },
        planned_stop_loss: { type: 'number' },
        actual_exit: { type: 'number' },
        quantity: { type: 'number' },
        fees_usd: { type: 'number' },
        setup_type: { type: 'string' },
        session_label: { type: 'string' },
        notes: { type: 'string' },
        trade_date: { type: 'string', description: 'ISO timestamp (optional, defaults to now)' },
      },
      required: ['instrument_id', 'direction', 'execution_status'],
    },
  },
  {
    type: 'function' as const,
    name: 'add_economic_event',
    description: 'Insert a verified manual economic calendar event into PostgreSQL.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        currency: { type: 'string', description: 'e.g. USD, EUR, GBP' },
        impact: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] },
        event_time_utc: { type: 'string', description: 'ISO date/time string' },
        forecast_value: { type: 'string' },
        previous_value: { type: 'string' },
        actual_value: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['title', 'currency', 'impact', 'event_time_utc'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_knowledge_sources',
    description: 'List all sources in the Source Approval Registry with approval status and chunk counts.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'create_knowledge_source',
    description: 'Add a new ICT source to the Source Approval Registry.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        creator: { type: 'string' },
        source_type: { type: 'string', description: 'e.g. video_series, transcript, user_notes, document' },
        url: { type: 'string' },
        approval_status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
        notes: { type: 'string' },
      },
      required: ['title', 'creator'],
    },
  },
  {
    type: 'function' as const,
    name: 'update_source_approval',
    description: 'Approve, reject, or set pending status for an existing source in the Source Approval Registry by source_id or exact title.',
    parameters: {
      type: 'object',
      properties: {
        source_id: { type: 'string' },
        source_title: { type: 'string' },
        approval_status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
      },
      required: ['approval_status'],
    },
  },
  {
    type: 'function' as const,
    name: 'ingest_knowledge_note',
    description: 'Log a transcript, study note, or ICT rule text directly into the Knowledge Base under an existing source (or default approved user notes source), preserving exact wording and indexing it for RAG.',
    parameters: {
      type: 'object',
      properties: {
        source_id: { type: 'string', description: 'Optional UUID of source; if omitted, uses first approved source.' },
        lesson_title: { type: 'string' },
        content: { type: 'string', description: 'Exact note/transcript text to store verbatim.' },
        knowledge_label: { type: 'string', enum: ['source_statement', 'structured_interpretation', 'unverified'] },
        category: { type: 'string' },
        concept_tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['lesson_title', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_knowledge_base',
    description: 'Search approved ICT knowledge chunks in PostgreSQL.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'navigate_to_page',
    description: 'Navigate the web application to one of the main pages.',
    parameters: {
      type: 'object',
      properties: {
        route: {
          type: 'string',
          enum: [
            'dashboard',
            'market-analysis',
            'analysis-history',
            'trading-journal',
            'performance',
            'knowledge-base',
            'settings',
          ],
        },
      },
      required: ['route'],
    },
  },
];

async function executeSiteTool(
  name: string,
  args: Record<string, unknown>,
  customPricing: Record<string, ModelPricing>,
  mutatedDomains: Set<string>,
  onNavigate: (route: string) => void
): Promise<ExecutedToolAction> {
  const db = getPool();

  try {
    if (name === 'get_performance_summary') {
      const period = typeof args.period === 'string' ? args.period : 'ALL';
      let cutoff: string | null = null;
      const now = new Date();
      if (period === '30D') {
        now.setDate(now.getDate() - 30);
        cutoff = now.toISOString();
      } else if (period === '90D') {
        now.setDate(now.getDate() - 90);
        cutoff = now.toISOString();
      } else if (period === 'YTD') {
        cutoff = new Date(now.getFullYear(), 0, 1).toISOString();
      }
      const res = cutoff
        ? await db.query(
            `SELECT trade_id, instrument_id, setup_type, direction, execution_status,
                    result_r::float8, result_usd::float8, trade_date
             FROM public.journal_trades WHERE trade_date >= $1 ORDER BY trade_date ASC`,
            [cutoff]
          )
        : await db.query(
            `SELECT trade_id, instrument_id, setup_type, direction, execution_status,
                    result_r::float8, result_usd::float8, trade_date
             FROM public.journal_trades ORDER BY trade_date ASC`
          );
      const metrics = computePerformanceMetrics(res.rows as TradeAnalyticsRow[]);
      return {
        name,
        ok: true,
        summary: `Loaded ${period} metrics (${metrics.takenTrades} taken trades).`,
        data: metrics,
      };
    }

    if (name === 'list_recent_trades') {
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 5));
      const res = await db.query(
        `SELECT trade_id, instrument_id, direction, execution_status, setup_type,
                actual_entry::float8, planned_stop_loss::float8, actual_exit::float8,
                result_r::float8, result_usd::float8, trade_date, notes
         FROM public.journal_trades ORDER BY trade_date DESC LIMIT $1`,
        [limit]
      );
      return {
        name,
        ok: true,
        summary: `Fetched ${res.rowCount ?? 0} recent journal trade(s).`,
        data: res.rows,
      };
    }

    if (name === 'list_recent_analyses') {
      const limit = Math.min(20, Math.max(1, Number(args.limit) || 5));
      const res = await db.query(
        `SELECT s.analysis_id, s.instrument_id, s.session_label, s.analysis_time_utc, s.status,
                o.bias, o.decision, o.setup_status
         FROM public.analysis_sessions s
         LEFT JOIN LATERAL (
           SELECT bias, decision, setup_status FROM public.analysis_outputs
           WHERE analysis_id = s.analysis_id ORDER BY generated_at DESC LIMIT 1
         ) o ON true
         ORDER BY s.analysis_time_utc DESC LIMIT $1`,
        [limit]
      );
      return {
        name,
        ok: true,
        summary: `Fetched ${res.rowCount ?? 0} recent analysis record(s).`,
        data: res.rows,
      };
    }

    if (name === 'log_journal_trade') {
      const schema = z.object({
        instrument_id: z.string().trim().min(1).max(20).toUpperCase(),
        direction: z.enum(['LONG', 'SHORT']),
        execution_status: z.enum(['TAKEN', 'SKIPPED', 'MISSED', 'CANCELLED']).default('TAKEN'),
        actual_entry: z.number().finite().optional(),
        planned_stop_loss: z.number().finite().optional(),
        actual_exit: z.number().finite().optional(),
        quantity: z.number().positive().optional().default(1),
        fees_usd: z.number().min(0).optional().default(0),
        setup_type: z.string().max(100).optional().default(''),
        session_label: z.string().max(60).optional().default(''),
        notes: z.string().max(3000).optional().default(''),
        trade_date: z.string().optional(),
      });
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        return { name, ok: false, summary: `Invalid trade arguments: ${parsed.error.issues[0]?.message}` };
      }
      const d = parsed.data;
      const instRes = await db.query(
        'SELECT point_value::float8 FROM public.instruments WHERE instrument_id = $1',
        [d.instrument_id]
      );
      if (instRes.rowCount === 0) {
        return { name, ok: false, summary: `Instrument ${d.instrument_id} does not exist.` };
      }
      const pointValue = Number(instRes.rows[0].point_value);
      let resultR: number | null = null;
      let resultUsd: number | null = null;
      if (d.execution_status === 'TAKEN' && d.actual_entry !== undefined) {
        const calc = computeTradeResult({
          direction: d.direction,
          actualEntry: d.actual_entry,
          plannedStopLoss: d.planned_stop_loss ?? null,
          actualExit: d.actual_exit ?? null,
          feesUsd: d.fees_usd,
          quantity: d.quantity,
          pointValue,
        });
        resultR = calc.resultR;
        resultUsd = calc.resultUsd;
      }
      const tradeDate =
        d.trade_date && !Number.isNaN(Date.parse(d.trade_date))
          ? new Date(d.trade_date).toISOString()
          : new Date().toISOString();

      const ins = await db.query(
        `INSERT INTO public.journal_trades
         (instrument_id, direction, setup_type, session_label, execution_status,
          actual_entry, actual_exit, planned_stop_loss, fees_usd, result_r, result_usd, quantity, trade_date, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING trade_id, instrument_id, direction, execution_status, result_r::float8, result_usd::float8`,
        [
          d.instrument_id,
          d.direction,
          d.setup_type || null,
          d.session_label || null,
          d.execution_status,
          d.actual_entry ?? null,
          d.actual_exit ?? null,
          d.planned_stop_loss ?? null,
          d.fees_usd,
          resultR,
          resultUsd,
          d.quantity,
          tradeDate,
          d.notes,
        ]
      );
      mutatedDomains.add('journal');
      mutatedDomains.add('dashboard');
      mutatedDomains.add('performance');
      const row = ins.rows[0];
      return {
        name,
        ok: true,
        summary: `Logged ${row.direction} ${row.instrument_id} (${row.execution_status})${row.result_r !== null ? ` · ${row.result_r}R` : ''}${row.result_usd !== null ? ` · $${row.result_usd}` : ''}`,
        data: row,
      };
    }

    if (name === 'add_economic_event') {
      const schema = z.object({
        title: z.string().trim().min(2).max(160),
        currency: z.string().trim().min(2).max(10).toUpperCase(),
        impact: z.enum(['LOW', 'MEDIUM', 'HIGH']),
        event_time_utc: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid event timestamp'),
        forecast_value: z.string().max(40).optional(),
        previous_value: z.string().max(40).optional(),
        actual_value: z.string().max(40).optional(),
        notes: z.string().max(500).optional(),
      });
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        return { name, ok: false, summary: `Invalid event: ${parsed.error.issues[0]?.message}` };
      }
      const d = parsed.data;
      const ins = await db.query(
        `INSERT INTO public.economic_events
         (event_time_utc, currency, title, impact, source, actual_value, forecast_value, previous_value, notes)
         VALUES ($1,$2,$3,$4,'manual_entry',$5,$6,$7,$8)
         RETURNING event_id, title, currency, impact, event_time_utc`,
        [
          new Date(d.event_time_utc).toISOString(),
          d.currency,
          d.title,
          d.impact,
          d.actual_value || null,
          d.forecast_value || null,
          d.previous_value || null,
          d.notes || null,
        ]
      );
      mutatedDomains.add('economic-events');
      return {
        name,
        ok: true,
        summary: `Saved [${d.impact}] ${d.currency} ${d.title}.`,
        data: ins.rows[0],
      };
    }

    if (name === 'list_knowledge_sources') {
      const res = await db.query(
        `SELECT s.source_id, s.title, s.creator, s.source_type, s.approval_status,
                (SELECT COUNT(*)::int FROM public.lessons l WHERE l.source_id = s.source_id) AS lesson_count
         FROM public.approved_sources s ORDER BY s.date_added DESC`
      );
      return {
        name,
        ok: true,
        summary: `Listed ${res.rowCount ?? 0} source(s) from Source Approval Registry.`,
        data: res.rows,
      };
    }

    if (name === 'create_knowledge_source') {
      const schema = z.object({
        title: z.string().trim().min(2).max(200),
        creator: z.string().trim().min(1).max(120),
        source_type: z.string().trim().max(60).optional().default('user_notes'),
        url: z.string().trim().optional(),
        approval_status: z.enum(['pending', 'approved', 'rejected']).optional().default('pending'),
        notes: z.string().max(1500).optional().default(''),
      });
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        return { name, ok: false, summary: `Invalid source: ${parsed.error.issues[0]?.message}` };
      }
      const d = parsed.data;
      const safeUrl =
        d.url && /^https?:\/\//i.test(d.url) ? d.url : null;
      const ins = await db.query(
        `INSERT INTO public.approved_sources (title, creator, url, source_type, approval_status, notes)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING source_id, title, creator, approval_status`,
        [d.title, d.creator, safeUrl, d.source_type, d.approval_status, d.notes]
      );
      mutatedDomains.add('knowledge');
      return {
        name,
        ok: true,
        summary: `Added source "${d.title}" (${d.approval_status}).`,
        data: ins.rows[0],
      };
    }

    if (name === 'update_source_approval') {
      const status = z.enum(['pending', 'approved', 'rejected']).safeParse(args.approval_status);
      if (!status.success) {
        return { name, ok: false, summary: 'Invalid approval_status.' };
      }
      let targetId = typeof args.source_id === 'string' && args.source_id.trim() ? args.source_id.trim() : null;
      if (!targetId && typeof args.source_title === 'string' && args.source_title.trim()) {
        const find = await db.query(
          'SELECT source_id FROM public.approved_sources WHERE title ILIKE $1 LIMIT 1',
          [`%${args.source_title.trim()}%`]
        );
        if (find.rowCount && find.rows[0]) targetId = find.rows[0].source_id as string;
      }
      if (!targetId) {
        return { name, ok: false, summary: 'Could not find matching source to update.' };
      }
      const upd = await db.query(
        'UPDATE public.approved_sources SET approval_status = $1 WHERE source_id = $2 RETURNING source_id, title, approval_status',
        [status.data, targetId]
      );
      if (upd.rowCount === 0) return { name, ok: false, summary: 'Source ID not found.' };
      await db.query(
        `UPDATE public.knowledge_chunks kc SET approval_status = $1
         FROM public.lessons l WHERE kc.lesson_id = l.lesson_id AND l.source_id = $2`,
        [status.data, targetId]
      );
      mutatedDomains.add('knowledge');
      return {
        name,
        ok: true,
        summary: `Updated "${upd.rows[0].title}" to ${status.data}.`,
        data: upd.rows[0],
      };
    }

    if (name === 'ingest_knowledge_note') {
      const title = typeof args.lesson_title === 'string' ? args.lesson_title.trim() : '';
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      if (!title || content.length < 10) {
        return { name, ok: false, summary: 'Provide a lesson_title and at least 10 characters of content.' };
      }
      let sourceId = typeof args.source_id === 'string' && args.source_id.trim() ? args.source_id.trim() : '';
      if (!sourceId) {
        const sRes = await db.query(
          "SELECT source_id FROM public.approved_sources WHERE approval_status = 'approved' ORDER BY date_added ASC LIMIT 1"
        );
        if (sRes.rowCount && sRes.rows[0]) {
          sourceId = sRes.rows[0].source_id as string;
        } else {
          const fallback = await db.query('SELECT source_id FROM public.approved_sources ORDER BY date_added ASC LIMIT 1');
          if (!fallback.rowCount) {
            return { name, ok: false, summary: 'No source exists in Source Approval Registry yet.' };
          }
          sourceId = fallback.rows[0].source_id as string;
        }
      }
      const label =
        args.knowledge_label === 'structured_interpretation' || args.knowledge_label === 'unverified'
          ? args.knowledge_label
          : 'source_statement';
      const conceptTags = Array.isArray(args.concept_tags)
        ? args.concept_tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      const res = await ingestKnowledgeDocument({
        sourceId,
        lessonTitle: title,
        category: typeof args.category === 'string' ? args.category : 'Logged Notes',
        content,
        conceptTags,
        timeframeTags: [],
        knowledgeLabel: label,
        customPricing,
      });
      mutatedDomains.add('knowledge');
      mutatedDomains.add('dashboard');
      return {
        name,
        ok: true,
        summary: `Logged "${title}" (${res.chunksCreated} chunk(s), ${res.chunksEmbedded} embedded).`,
        data: res,
      };
    }

    if (name === 'search_knowledge_base') {
      const q = typeof args.query === 'string' ? args.query : '';
      const rag = await retrieveRelevantChunks(q, 5, customPricing);
      return {
        name,
        ok: true,
        summary: `Found ${rag.chunks.length} approved chunk(s) via ${rag.mode}.`,
        data: rag.chunks.map((c) => ({
          source: c.source_title,
          lesson: c.lesson_title,
          label: c.knowledge_label,
          timestamp: c.timestamp_start,
          excerpt: c.content.slice(0, 450),
        })),
      };
    }

    if (name === 'navigate_to_page') {
      const allowed = [
        'dashboard',
        'market-analysis',
        'analysis-history',
        'trading-journal',
        'performance',
        'knowledge-base',
        'settings',
      ];
      const route = typeof args.route === 'string' ? args.route : '';
      if (!allowed.includes(route)) {
        return { name, ok: false, summary: `Unknown route "${route}".` };
      }
      onNavigate(route);
      return { name, ok: true, summary: `Navigated to ${route}.`, data: { route } };
    }

    return { name, ok: false, summary: `Unknown tool "${name}".` };
  } catch (err) {
    return {
      name,
      ok: false,
      summary: err instanceof Error ? err.message : 'Tool execution failed.',
    };
  }
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AssistantAttachment {
  kind: 'image' | 'text';
  fileName: string;
  mimeType: string;
  data: string; // base64 (without data: prefix) for image, plain text for text/transcript/csv
}

export interface PendingToolConfirmation {
  id: string;
  name: string;
  args: Record<string, unknown>;
  preview: string;
}

const WRITE_TOOL_NAMES = new Set([
  'log_journal_trade',
  'add_economic_event',
  'create_knowledge_source',
  'update_source_approval',
  'ingest_knowledge_note',
]);

function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'log_journal_trade') {
    return `Log ${args.direction ?? ''} ${args.instrument_id ?? ''} (${args.execution_status ?? 'TAKEN'})${args.actual_entry !== undefined ? ` entry ${args.actual_entry}` : ''}${args.planned_stop_loss !== undefined ? ` SL ${args.planned_stop_loss}` : ''}${args.actual_exit !== undefined ? ` exit ${args.actual_exit}` : ''}`;
  }
  if (name === 'add_economic_event') {
    return `Add event [${args.impact ?? 'HIGH'}] ${args.currency ?? 'USD'} ${args.title ?? ''}`;
  }
  if (name === 'create_knowledge_source') {
    return `Create source "${args.title ?? ''}" (${args.approval_status ?? 'pending'})`;
  }
  if (name === 'update_source_approval') {
    return `Mark source ${args.source_title || args.source_id || ''} as ${args.approval_status ?? ''}`;
  }
  if (name === 'ingest_knowledge_note') {
    return `Log note/transcript "${args.lesson_title ?? ''}" (${String(args.content ?? '').length} chars)`;
  }
  return `Execute ${name}`;
}

export async function runConfirmedSiteAction(params: {
  name: string;
  args: Record<string, unknown>;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{ action: ExecutedToolAction; mutatedDomains: string[]; navigateTo: string | null }> {
  const mutatedDomains = new Set<string>();
  let navigateTo: string | null = null;
  const action = await executeSiteTool(
    params.name,
    params.args,
    params.customPricing ?? {},
    mutatedDomains,
    (route) => {
      navigateTo = route;
    }
  );
  return { action, mutatedDomains: Array.from(mutatedDomains), navigateTo };
}

export async function runSiteAssistantChat(params: {
  messages: ChatTurnMessage[];
  activeRoute: string;
  attachments?: AssistantAttachment[];
  confirmWriteActions?: boolean;
  modelOverride?: string;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{
  reply: string;
  actions: ExecutedToolAction[];
  pendingConfirmations: PendingToolConfirmation[];
  mutatedDomains: string[];
  navigateTo: string | null;
  modelId: string;
  costUsd: number;
  retries: number;
}> {
  const ai = getClient();
  const modelId = params.modelOverride?.trim() || AI_CONFIG.learningModel;
  const pricing = params.customPricing ?? {};

  const systemInstruction = [
    'You are the integrated ICT Trading Intelligence site assistant.',
    `The user is currently viewing the "${params.activeRoute}" page.`,
    'You can read live data and execute REAL actions on the website using your provided tools: log trades in the journal, add manual economic events, create/approve/reject knowledge sources, log/ingest notes or verbatim transcripts into the Knowledge Base, search approved ICT knowledge, check performance/trades/analyses, and navigate between pages.',
    'If the user attaches a chart screenshot, analyze it strictly using ICT concepts (no RSI/MACD/moving averages). If the user attaches a transcript/text file and asks to log or extract it, use ingest_knowledge_note preserving the exact wording verbatim.',
    'STRICT ICT & HONESTY RULES:',
    '- When logging notes, quotes, or transcripts via ingest_knowledge_note, preserve the user text EXACTLY as written — do not alter or invent wording.',
    '- Never fabricate trade stats, prices, news events, or database records. Always call the corresponding tool.',
    '- Never introduce non-ICT indicators (RSI, MACD, moving averages, etc.).',
    '- Confirm clearly and concisely what exact action you executed (or queued for confirmation) and any resulting IDs/values.',
  ].join('\n');

  const trimmedMessages = params.messages.slice(-12);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const baseHistory: any[] = trimmedMessages.map((m, idx) => {
    const isLastUser = idx === trimmedMessages.length - 1 && m.role === 'user';
    if (m.role === 'user') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const blocks: any[] = [];
      if (isLastUser && params.attachments && params.attachments.length > 0) {
        for (const att of params.attachments) {
          if (att.kind === 'image') {
            blocks.push({ type: 'text', text: `Attached image: ${att.fileName}` });
            blocks.push({ type: 'image', mime_type: att.mimeType, data: att.data });
          } else {
            const safeExcerpt = att.data.slice(0, 45_000);
            blocks.push({
              type: 'text',
              text: `Attached file (${att.fileName}):\n${safeExcerpt}`,
            });
          }
        }
      }
      blocks.push({ type: 'text', text: m.text });
      return { type: 'user_input' as const, content: blocks };
    }
    return { type: 'model_output' as const, content: [{ type: 'text' as const, text: m.text }] };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const runningInput: any[] = [...baseHistory];
  const actions: ExecutedToolAction[] = [];
  const pendingConfirmations: PendingToolConfirmation[] = [];
  const mutatedDomains = new Set<string>();
  let navigateTo: string | null = null;
  let totalCost = 0;
  let totalRetries = 0;
  let finalReply = '';

  const maxTurns = 4;
  for (let turn = 0; turn < maxTurns; turn++) {
    const startedAt = Date.now();
    try {
      const { result: interaction, retries } = await withGeminiRetry(() =>
        ai.interactions.create({
          model: modelId,
          system_instruction: systemInstruction,
          input: runningInput,
          tools: assistantTools,
          store: false,
        })
      );
      totalRetries += retries;

      const latencyMs = Date.now() - startedAt;
      const { tokensIn, tokensOut, totalTokens } = extractTokens(interaction);
      totalCost += await logAiUsage({
        requestType: 'learning_assistant',
        modelId,
        tokensIn,
        tokensOut,
        totalTokens,
        latencyMs,
        status: 'success',
        customPricing: pricing,
      });

      const steps = interaction.steps ?? [];
      const calls = steps.filter(
        (step): step is Extract<typeof step, { type: 'function_call' }> =>
          step.type === 'function_call'
      );

      if (calls.length === 0) {
        finalReply = interaction.output_text?.trim() || 'Action completed.';
        break;
      }

      const resultSteps = [];
      let pausedForConfirmation = false;
      for (const call of calls) {
        const argObj =
          call.arguments && typeof call.arguments === 'object'
            ? (call.arguments as Record<string, unknown>)
            : {};

        if (params.confirmWriteActions && WRITE_TOOL_NAMES.has(call.name)) {
          pendingConfirmations.push({
            id: call.id || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: call.name,
            args: argObj,
            preview: summarizeToolArgs(call.name, argObj),
          });
          pausedForConfirmation = true;
          continue;
        }

        const executed = await executeSiteTool(
          call.name,
          argObj,
          pricing,
          mutatedDomains,
          (route) => {
            navigateTo = route;
          }
        );
        actions.push(executed);
        resultSteps.push({
          type: 'function_result' as const,
          call_id: call.id,
          name: call.name,
          result: JSON.stringify(executed),
        });
      }

      if (pausedForConfirmation) {
        finalReply =
          interaction.output_text?.trim() ||
          `I prepared ${pendingConfirmations.length} action(s) that will modify your database. Please confirm below to execute.`;
        break;
      }

      runningInput.push(...steps, ...resultSteps);
      finalReply = interaction.output_text?.trim() || finalReply;
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      await logAiUsage({
        requestType: 'learning_assistant',
        modelId,
        tokensIn: 0,
        tokensOut: 0,
        totalTokens: 0,
        latencyMs,
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
        customPricing: pricing,
      });
      throw err;
    }
  }

  return {
    reply:
      finalReply ||
      (pendingConfirmations.length > 0
        ? 'Please confirm the pending database action(s) below.'
        : actions.length > 0
          ? actions.map((a) => a.summary).join(' ')
          : 'Done.'),
    actions,
    pendingConfirmations,
    mutatedDomains: Array.from(mutatedDomains),
    navigateTo,
    modelId,
    costUsd: Number(totalCost.toFixed(6)),
    retries: totalRetries,
  };
}
