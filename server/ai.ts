import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  AI_CONFIG,
  estimateCostUsd,
  isGeminiConfigured,
  type ModelPricing,
} from './config.ts';
import { getPool } from './db.ts';

export class GeminiNotConfiguredError extends Error {
  public readonly statusCode = 503;
  constructor() {
    super(
      'GEMINI_API_KEY is not configured in the server environment. Add it via your hosting Secrets panel or .env file and restart the server.'
    );
    this.name = 'GeminiNotConfiguredError';
  }
}

export class GeminiResponseValidationError extends Error {
  public readonly statusCode = 502;
  constructor(message: string) {
    super(message);
    this.name = 'GeminiResponseValidationError';
  }
}

function getClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new GeminiNotConfiguredError();
  }
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|timeout)\b/i.test(
    msg
  );
}

export async function withGeminiRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 900
): Promise<{ result: T; retries: number }> {
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const result = await fn();
      return { result, retries: attempt };
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableGeminiError(err)) {
        throw err;
      }
      const waitMs = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      await new Promise((r) => setTimeout(r, waitMs));
      attempt += 1;
    }
  }
}

export async function pingGeminiHealth(modelOverride?: string): Promise<{
  ok: boolean;
  model: string;
  latencyMs: number;
  error?: string;
}> {
  const model = modelOverride?.trim() || AI_CONFIG.analysisModel;
  const startedAt = Date.now();
  try {
    const ai = getClient();
    const { result } = await withGeminiRetry(
      () =>
        ai.interactions.create({
          model,
          input: 'Reply with OK.',
          store: false,
          generation_config: { thinking_level: 'low' },
        }),
      1,
      600
    );
    const latencyMs = Date.now() - startedAt;
    const { tokensIn, tokensOut, totalTokens } = extractTokens(result);
    await logAiUsage({
      requestType: 'learning_assistant',
      modelId: model,
      tokensIn,
      tokensOut,
      totalTokens,
      latencyMs,
      status: 'success',
    });
    return { ok: true, model, latencyMs };
  } catch (err) {
    return {
      ok: false,
      model,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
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
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
  const tokensIn = num(usage.input_tokens ?? usage.total_input_tokens ?? usage.promptTokenCount ?? usage.prompt_token_count);
  const tokensOut = num(usage.output_tokens ?? usage.total_output_tokens ?? usage.candidatesTokenCount ?? usage.candidates_token_count);
  const totalTokens = num(usage.total_tokens ?? usage.totalTokenCount) || tokensIn + tokensOut;
  return { tokensIn, tokensOut, totalTokens };
}

export async function logAiUsage(params: {
  requestType: 'market_analysis' | 'learning_assistant' | 'embedding_ingest' | 'embedding_query';
  modelId: string;
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
  latencyMs: number;
  status: 'success' | 'error';
  errorMessage?: string | null;
  relatedId?: string | null;
  customPricing?: Record<string, ModelPricing>;
}): Promise<number> {
  const estimatedCost = estimateCostUsd(
    params.modelId,
    params.tokensIn,
    params.tokensOut,
    params.customPricing
  );
  try {
    const db = getPool();
    await db.query(
      `INSERT INTO public.ai_usage_logs
       (request_type, model_id, provider, tokens_in, tokens_out, total_tokens, estimated_cost_usd, latency_ms, status, error_message, related_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        params.requestType,
        params.modelId,
        AI_CONFIG.provider,
        params.tokensIn,
        params.tokensOut,
        params.totalTokens,
        estimatedCost,
        params.latencyMs,
        params.status,
        params.errorMessage ? params.errorMessage.slice(0, 1000) : null,
        params.relatedId ?? null,
      ]
    );
  } catch (err) {
    console.error('Failed to persist ai_usage_logs record:', err instanceof Error ? err.message : err);
  }
  return estimatedCost;
}

export async function generateEmbedding1536(
  text: string,
  requestType: 'embedding_ingest' | 'embedding_query' = 'embedding_ingest',
  relatedId?: string | null,
  customPricing?: Record<string, ModelPricing>
): Promise<number[]> {
  const ai = getClient();
  const modelId = AI_CONFIG.embeddingModel;
  const startedAt = Date.now();
  // Estimate input tokens (~4 chars/token) when SDK omits usage metadata on embedContent.
  const estimatedInputTokens = Math.max(1, Math.ceil(text.length / 4));
  try {
    const { result } = await withGeminiRetry(() =>
      ai.models.embedContent({
        model: modelId,
        contents: text,
        config: {
          outputDimensionality: AI_CONFIG.embeddingDimensions,
        },
      })
    );
    const values = result.embeddings?.[0]?.values;
    if (!values || !Array.isArray(values) || values.length !== AI_CONFIG.embeddingDimensions) {
      throw new Error(
        `Embedding returned unexpected dimensionality (${values?.length ?? 0}, expected ${AI_CONFIG.embeddingDimensions}).`
      );
    }
    const latencyMs = Date.now() - startedAt;
    const rawMeta = extractTokens(result);
    const tokensIn = rawMeta.tokensIn > 0 ? rawMeta.tokensIn : estimatedInputTokens;
    await logAiUsage({
      requestType,
      modelId,
      tokensIn,
      tokensOut: 0,
      totalTokens: tokensIn,
      latencyMs,
      status: 'success',
      relatedId,
      customPricing,
    });
    return values;
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    await logAiUsage({
      requestType,
      modelId,
      tokensIn: 0,
      tokensOut: 0,
      totalTokens: 0,
      latencyMs,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
      relatedId,
      customPricing,
    });
    throw err;
  }
}

// Strict ICT top-down analysis output schema (Zod + JSON Schema)
const scenarioSchema = z.object({
  condition: z.string(),
  target: z.string(),
  invalidation: z.string(),
});

const tpLevelSchema = z.object({
  label: z.string(),
  price: z.number().nullable(),
  rationale: z.string(),
});

export const ictAnalysisOutputSchema = z.object({
  analysis_status: z.enum(['VALID_SETUP', 'NO_TRADE', 'INSUFFICIENT_DATA']),
  instrument: z.string(),
  directional_bias: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL', 'UNCLEAR']),
  higher_timeframe_context: z.string(),
  market_structure: z.string(),
  liquidity_observations: z.array(z.string()),
  pd_arrays: z.array(z.string()),
  intermediate_timeframe_analysis: z.string(),
  lower_timeframe_confirmation: z.string(),
  setup_type: z.string().nullable(),
  side: z.enum(['LONG', 'SHORT']).nullable(),
  entry: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      rationale: z.string(),
    })
    .nullable(),
  stop_loss: z.number().nullable(),
  take_profit_levels: z.array(tpLevelSchema),
  invalidation_conditions: z.array(z.string()),
  reasoning: z.string(),
  evidence_for: z.array(z.string()),
  evidence_against: z.array(z.string()),
  missing_information: z.array(z.string()),
  knowledge_sources: z.array(z.string()),
  bullish_scenario: scenarioSchema,
  bearish_scenario: scenarioSchema,
  exit_guidance: z.string(),
});

export type IctAnalysisOutput = z.infer<typeof ictAnalysisOutputSchema>;

const analysisJsonSchema = {
  type: 'object',
  properties: {
    analysis_status: {
      type: 'string',
      enum: ['VALID_SETUP', 'NO_TRADE', 'INSUFFICIENT_DATA'],
    },
    instrument: { type: 'string' },
    directional_bias: {
      type: 'string',
      enum: ['BULLISH', 'BEARISH', 'NEUTRAL', 'UNCLEAR'],
    },
    higher_timeframe_context: { type: 'string' },
    market_structure: { type: 'string' },
    liquidity_observations: { type: 'array', items: { type: 'string' } },
    pd_arrays: { type: 'array', items: { type: 'string' } },
    intermediate_timeframe_analysis: { type: 'string' },
    lower_timeframe_confirmation: { type: 'string' },
    setup_type: { type: ['string', 'null'] },
    side: { type: ['string', 'null'], enum: ['LONG', 'SHORT', null] },
    entry: {
      type: ['object', 'null'],
      properties: {
        min: { type: ['number', 'null'] },
        max: { type: ['number', 'null'] },
        rationale: { type: 'string' },
      },
      required: ['min', 'max', 'rationale'],
    },
    stop_loss: { type: ['number', 'null'] },
    take_profit_levels: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          price: { type: ['number', 'null'] },
          rationale: { type: 'string' },
        },
        required: ['label', 'price', 'rationale'],
      },
    },
    invalidation_conditions: { type: 'array', items: { type: 'string' } },
    reasoning: { type: 'string' },
    evidence_for: { type: 'array', items: { type: 'string' } },
    evidence_against: { type: 'array', items: { type: 'string' } },
    missing_information: { type: 'array', items: { type: 'string' } },
    knowledge_sources: { type: 'array', items: { type: 'string' } },
    bullish_scenario: {
      type: 'object',
      properties: {
        condition: { type: 'string' },
        target: { type: 'string' },
        invalidation: { type: 'string' },
      },
      required: ['condition', 'target', 'invalidation'],
    },
    bearish_scenario: {
      type: 'object',
      properties: {
        condition: { type: 'string' },
        target: { type: 'string' },
        invalidation: { type: 'string' },
      },
      required: ['condition', 'target', 'invalidation'],
    },
    exit_guidance: { type: 'string' },
  },
  required: [
    'analysis_status',
    'instrument',
    'directional_bias',
    'higher_timeframe_context',
    'market_structure',
    'liquidity_observations',
    'pd_arrays',
    'intermediate_timeframe_analysis',
    'lower_timeframe_confirmation',
    'setup_type',
    'side',
    'entry',
    'stop_loss',
    'take_profit_levels',
    'invalidation_conditions',
    'reasoning',
    'evidence_for',
    'evidence_against',
    'missing_information',
    'knowledge_sources',
    'bullish_scenario',
    'bearish_scenario',
    'exit_guidance',
  ],
};

export interface RetrievedChunkRef {
  chunk_id: string;
  lesson_title: string;
  source_title: string;
  creator: string;
  lesson_url: string | null;
  timestamp_start: string | null;
  timestamp_end: string | null;
  knowledge_label: string;
  content: string;
}

export interface ChartImagePayload {
  timeframe: string;
  mimeType: string;
  base64Data: string;
}

export async function runTopDownIctAnalysis(params: {
  analysisId: string;
  instrument: string;
  contract: string;
  priceFeed: string;
  analysisTimeUtc: string;
  timezone: string;
  sessionLabel: string;
  notes: string;
  missingTimeframes: string[];
  charts: ChartImagePayload[];
  ohlcSummaryText: string | null;
  economicEventsText: string | null;
  ragChunks: RetrievedChunkRef[];
  modelOverride?: string;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{
  output: IctAnalysisOutput;
  modelId: string;
  tokensIn: number;
  tokensOut: number;
  totalTokens: number;
  costUsd: number;
  latencyMs: number;
}> {
  const ai = getClient();
  const modelId = params.modelOverride?.trim() || AI_CONFIG.analysisModel;
  const startedAt = Date.now();

  const systemInstruction = [
    'You are an institutional Inner Circle Trader (ICT) top-down market analysis engine.',
    'METHODOLOGY RULE (STRICT): Use ONLY ICT concepts (market structure, MSS, BOS, BSL/SSL liquidity, draws on liquidity, FVG, IFVG, Order Blocks, Breaker Blocks, Mitigation Blocks, OTE, Dealing Ranges, Premium/Discount, EQH/EQL, PDH/PDL, PWH/PWL, NWOG/NDOG, Killzones, Silver Bullet, SMT only if confirmed). NEVER reference RSI, MACD, moving averages, Bollinger Bands, Fibonacci extensions outside ICT OTE, Elliott Wave, or generic retail indicators.',
    'EVIDENCE & HONESTY RULE: Only state price levels, structures, and PD arrays you can clearly verify from the attached chart images or OHLC CSV data. Do NOT invent prices, candles, timestamps, or news events.',
    'INSUFFICIENT DATA RULE: If critical timeframes are missing, chart images are unreadable, or price levels cannot be confirmed, set analysis_status to "INSUFFICIENT_DATA", leave numeric entry/stop_loss/targets as null, and enumerate exact gaps in missing_information.',
    'NO TRADE RULE: If data is sufficient to read structure but price lacks clear HTF alignment, displacement, liquidity sweep, or clean invalidation, set analysis_status to "NO_TRADE" and explain why.',
    'VALID SETUP RULE: Only set analysis_status to "VALID_SETUP" when HTF narrative, liquidity draw, displacement/MSS, PD array entry zone, concrete invalidation stop loss, and concrete liquidity targets are all supported by provided evidence.',
    'Always provide both bullish_scenario and bearish_scenario, clear evidence_for and evidence_against, and cite ONLY chunk/source labels supplied in the Approved ICT Knowledge section.',
    'CLARITY & STRUCTURE RULE (DO NOT SHORTEN): Preserve 100% of analytical depth, price levels, dates, sweeps, swings, and reasoning — NEVER shorten or summarize away details. Instead, format multi-sentence text fields (higher_timeframe_context, market_structure, intermediate_timeframe_analysis, lower_timeframe_confirmation, reasoning, exit_guidance) into easy-to-read structured lines separated by newlines using clear short labels and bullet points, for example:\nMacro Range: ...\n- Sequence Step 1: ...\n- Sequence Step 2: ...\nCurrent Rejection / Status: ...\nKey Conflict / Takeaway: ...',
    'Respond strictly with valid JSON matching the requested schema.',
  ].join('\n');

  const ragContext =
    params.ragChunks.length > 0
      ? params.ragChunks
          .map(
            (c, i) =>
              `[SRC-${i + 1}] ${c.source_title} (${c.creator}) — ${c.lesson_title} [${c.knowledge_label}${
                c.timestamp_start ? ` @ ${c.timestamp_start}${c.timestamp_end ? `-${c.timestamp_end}` : ''}` : ''
              }]:\n${c.content}`
          )
          .join('\n\n')
      : 'No approved ICT knowledge chunks matched this query in the database yet. State clearly in knowledge_sources if none were applied.';

  const userText = [
    `Instrument: ${params.instrument} (Contract: ${params.contract || 'unspecified'}, Price Feed: ${params.priceFeed || 'unspecified'})`,
    `Analysis Time (UTC): ${params.analysisTimeUtc} | Timezone: ${params.timezone} | Session: ${params.sessionLabel || 'unspecified'}`,
    `Attached Chart Timeframes: ${params.charts.map((c) => c.timeframe).join(', ') || 'None'}`,
    `Missing Required Timeframes: ${params.missingTimeframes.join(', ') || 'None'}`,
    params.notes ? `Trader Context Notes:\n${params.notes}` : 'Trader Context Notes: None provided.',
    params.ohlcSummaryText ? `OHLC CSV Deterministic Summary:\n${params.ohlcSummaryText}` : 'OHLC CSV Data: None provided.',
    params.economicEventsText
      ? `Economic Calendar Context (Forex Factory / Manual):\n${params.economicEventsText}`
      : 'Economic Calendar Context: No economic events fell within this session window.',
    `\nApproved ICT Knowledge Base Context:\n${ragContext}`,
    '\nPerform a disciplined top-down ICT analysis from the highest provided timeframe down to the lowest. If required timeframes are missing or price cannot be read reliably, return INSUFFICIENT_DATA rather than fabricating levels.',
  ].join('\n\n');

  const inputBlocks: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
  > = [];

  for (const chart of params.charts) {
    inputBlocks.push({
      type: 'text',
      text: `Chart Screenshot — Timeframe: ${chart.timeframe}`,
    });
    inputBlocks.push({
      type: 'image',
      mime_type: chart.mimeType,
      data: chart.base64Data,
    });
  }
  inputBlocks.push({ type: 'text', text: userText });

  try {
    const { result: interaction, retries } = await withGeminiRetry(() =>
      ai.interactions.create({
        model: modelId,
        system_instruction: systemInstruction,
        input: inputBlocks,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: analysisJsonSchema,
        },
      })
    );
    if (retries > 0) {
      console.log(`Market analysis succeeded after ${retries} retry attempt(s).`);
    }

    const latencyMs = Date.now() - startedAt;
    const { tokensIn, tokensOut, totalTokens } = extractTokens(interaction);
    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      await logAiUsage({
        requestType: 'market_analysis',
        modelId,
        tokensIn,
        tokensOut,
        totalTokens,
        latencyMs,
        status: 'error',
        errorMessage: 'Empty output_text returned from Gemini.',
        relatedId: params.analysisId,
        customPricing: params.customPricing,
      });
      throw new GeminiResponseValidationError('Gemini returned an empty response for market analysis.');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      await logAiUsage({
        requestType: 'market_analysis',
        modelId,
        tokensIn,
        tokensOut,
        totalTokens,
        latencyMs,
        status: 'error',
        errorMessage: 'Invalid JSON returned from Gemini.',
        relatedId: params.analysisId,
        customPricing: params.customPricing,
      });
      throw new GeminiResponseValidationError('Gemini returned malformed JSON. Analysis was not saved as a valid setup.');
    }

    const validated = ictAnalysisOutputSchema.safeParse(parsedJson);
    if (!validated.success) {
      await logAiUsage({
        requestType: 'market_analysis',
        modelId,
        tokensIn,
        tokensOut,
        totalTokens,
        latencyMs,
        status: 'error',
        errorMessage: `Schema validation failed: ${validated.error.issues.map((i) => i.path.join('.')).join(', ')}`,
        relatedId: params.analysisId,
        customPricing: params.customPricing,
      });
      throw new GeminiResponseValidationError(
        `Analysis output failed strict schema validation: ${validated.error.issues[0]?.message ?? 'invalid structure'}`
      );
    }

    const costUsd = await logAiUsage({
      requestType: 'market_analysis',
      modelId,
      tokensIn,
      tokensOut,
      totalTokens,
      latencyMs,
      status: 'success',
      relatedId: params.analysisId,
      customPricing: params.customPricing,
    });

    return {
      output: validated.data,
      modelId,
      tokensIn,
      tokensOut,
      totalTokens,
      costUsd,
      latencyMs,
    };
  } catch (err) {
    if (err instanceof GeminiResponseValidationError || err instanceof GeminiNotConfiguredError) {
      throw err;
    }
    const latencyMs = Date.now() - startedAt;
    await logAiUsage({
      requestType: 'market_analysis',
      modelId,
      tokensIn: 0,
      tokensOut: 0,
      totalTokens: 0,
      latencyMs,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
      relatedId: params.analysisId,
      customPricing: params.customPricing,
    });
    throw err;
  }
}

export const learningAnswerSchema = z.object({
  answer: z.string(),
  citations: z.array(
    z.object({
      source_ref: z.string(),
      quote_or_summary: z.string(),
      knowledge_label: z.string(),
    })
  ),
  has_sufficient_sources: z.boolean(),
  missing_coverage: z.string().nullable(),
  follow_up_questions: z.array(z.string()),
});

export type LearningAnswerOutput = z.infer<typeof learningAnswerSchema>;

const learningJsonSchema = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    citations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source_ref: { type: 'string' },
          quote_or_summary: { type: 'string' },
          knowledge_label: { type: 'string' },
        },
        required: ['source_ref', 'quote_or_summary', 'knowledge_label'],
      },
    },
    has_sufficient_sources: { type: 'boolean' },
    missing_coverage: { type: ['string', 'null'] },
    follow_up_questions: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'answer',
    'citations',
    'has_sufficient_sources',
    'missing_coverage',
    'follow_up_questions',
  ],
};

export async function answerIctLearningQuestion(params: {
  question: string;
  ragChunks: RetrievedChunkRef[];
  modelOverride?: string;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{
  result: LearningAnswerOutput;
  modelId: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
}> {
  const ai = getClient();
  const modelId = params.modelOverride?.trim() || AI_CONFIG.learningModel;
  const startedAt = Date.now();

  const systemInstruction = [
    'You are the ICT Learning Assistant grounded strictly in approved Inner Circle Trader (ICT) source material stored in the user Knowledge Base.',
    'STRICT GROUNDING: Cite ONLY the retrieved excerpts supplied below. Distinguish clearly between "source_statement" (direct teaching) and "structured_interpretation" (synthesized rules).',
    'HONESTY RULE: If the retrieved excerpts do NOT contain enough approved material to answer the question accurately, set has_sufficient_sources to false and explain clearly in missing_coverage what approved source material is needed.',
    'Never introduce non-ICT indicators (RSI, MACD, moving averages, etc.) and never fabricate video URLs or timestamps.',
    'Respond strictly with valid JSON matching the requested schema.',
  ].join('\n');

  const contextBlock =
    params.ragChunks.length > 0
      ? params.ragChunks
          .map(
            (c, i) =>
              `[SRC-${i + 1}] ${c.source_title} (${c.creator}) — ${c.lesson_title} | Label: ${c.knowledge_label}${
                c.timestamp_start ? ` | Time: ${c.timestamp_start}${c.timestamp_end ? `-${c.timestamp_end}` : ''}` : ''
              }\n${c.content}`
          )
          .join('\n\n')
      : 'NO APPROVED KNOWLEDGE CHUNKS MATCHED THIS QUERY.';

  try {
    const { result: interaction } = await withGeminiRetry(() =>
      ai.interactions.create({
        model: modelId,
        system_instruction: systemInstruction,
        input: `Question: ${params.question}\n\nRetrieved Approved ICT Knowledge Base Excerpts:\n${contextBlock}`,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: learningJsonSchema,
        },
      })
    );

    const latencyMs = Date.now() - startedAt;
    const { tokensIn, tokensOut, totalTokens } = extractTokens(interaction);
    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new GeminiResponseValidationError('Gemini returned an empty response for the learning query.');
    }
    const parsed = learningAnswerSchema.safeParse(JSON.parse(rawText));
    if (!parsed.success) {
      throw new GeminiResponseValidationError('Learning assistant output did not match expected schema.');
    }

    const costUsd = await logAiUsage({
      requestType: 'learning_assistant',
      modelId,
      tokensIn,
      tokensOut,
      totalTokens,
      latencyMs,
      status: 'success',
      customPricing: params.customPricing,
    });

    return { result: parsed.data, modelId, tokensIn, tokensOut, costUsd, latencyMs };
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
    throw err;
  }
}
