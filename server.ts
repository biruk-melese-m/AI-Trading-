import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  AI_CONFIG,
  DEFAULT_MODEL_PRICING,
  isDatabaseConfigured,
  isGeminiConfigured,
  type ModelPricing,
} from './server/config.ts';
import { ensureSchemaExtensions, getPool, testDatabaseConnection } from './server/db.ts';
import {
  computePerformanceMetrics,
  computeRiskReward,
  computeTradeResult,
  parseOhlcCsv,
  type InstrumentSpec,
  type TradeAnalyticsRow,
} from './server/calculations.ts';
import {
  answerIctLearningQuestion,
  GeminiNotConfiguredError,
  GeminiResponseValidationError,
  pingGeminiHealth,
  runTopDownIctAnalysis,
  type ChartImagePayload,
} from './server/ai.ts';
import {
  embedPendingChunks,
  ingestKnowledgeDocument,
  retrieveRelevantChunks,
  sha256Hex,
} from './server/rag.ts';
import {
  extractVerbatimCorePrinciples,
  normalizeTranscriptText,
  runConfirmedSiteAction,
  runSiteAssistantChat,
  type AssistantAttachment,
} from './server/assistant.ts';
import {
  getForexFactorySyncState,
  startForexFactoryAutoSync,
  syncForexFactoryNews,
} from './server/forexfactory.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REQUIRED_TIMEFRAMES = ['1D', '4H', '1H', '15m', '5m', '3m', '1m'] as const;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const optionalUrlSchema = z
  .string()
  .trim()
  .optional()
  .nullable()
  .refine((v) => !v || isValidHttpUrl(v), { message: 'URL must start with http:// or https://' });

interface AppSettingsRecord {
  workspaceName: string;
  defaultInstrument: string;
  defaultTimezone: string;
  analysisModel: string;
  learningModel: string;
  monthlyBudgetUsd: number;
  budgetWarningPct: number;
  customPricing: Record<string, ModelPricing>;
}

const DEFAULT_SETTINGS: AppSettingsRecord = {
  workspaceName: 'ICT Research Desk',
  defaultInstrument: 'NQ',
  defaultTimezone: 'America/New_York',
  analysisModel: AI_CONFIG.analysisModel,
  learningModel: AI_CONFIG.learningModel,
  monthlyBudgetUsd: 25,
  budgetWarningPct: 80,
  customPricing: DEFAULT_MODEL_PRICING,
};

const settingsSchema = z.object({
  workspaceName: z.string().trim().min(1).max(80).optional(),
  defaultInstrument: z.string().trim().min(1).max(20).optional(),
  defaultTimezone: z.string().trim().min(1).max(60).optional(),
  analysisModel: z.enum(['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']).optional(),
  learningModel: z.enum(['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']).optional(),
  monthlyBudgetUsd: z.number().min(0).max(10000).optional(),
  budgetWarningPct: z.number().min(1).max(100).optional(),
  customPricing: z
    .record(
      z.string(),
      z.object({
        inputPerMillionUsd: z.number().min(0).max(500),
        outputPerMillionUsd: z.number().min(0).max(500),
      })
    )
    .optional(),
});

async function loadAppSettings(): Promise<AppSettingsRecord> {
  try {
    const db = getPool();
    const res = await db.query(
      "SELECT value_json FROM public.app_settings WHERE settings_key = 'global'"
    );
    if (res.rowCount && res.rows[0]?.value_json) {
      const saved = res.rows[0].value_json as Partial<AppSettingsRecord>;
      return {
        ...DEFAULT_SETTINGS,
        ...saved,
        customPricing: {
          ...DEFAULT_MODEL_PRICING,
          ...(saved.customPricing ?? {}),
        },
      };
    }
  } catch {
    // Return defaults if DB not ready
  }
  return DEFAULT_SETTINGS;
}

function getDateCutoff(period?: string): string | null {
  const now = new Date();
  if (period === '30D') {
    now.setDate(now.getDate() - 30);
    return now.toISOString();
  }
  if (period === '90D') {
    now.setDate(now.getDate() - 90);
    return now.toISOString();
  }
  if (period === 'YTD') {
    return new Date(now.getFullYear(), 0, 1).toISOString();
  }
  return null;
}

function sendError(res: Response, err: unknown, fallbackStatus = 500): void {
  if (err instanceof GeminiNotConfiguredError) {
    res.status(503).json({ error: err.message, code: 'GEMINI_NOT_CONFIGURED' });
    return;
  }
  if (err instanceof GeminiResponseValidationError) {
    res.status(502).json({ error: err.message, code: 'GEMINI_VALIDATION_FAILED' });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server error';
  res.status(fallbackStatus).json({ error: msg });
}

function parseDataUrlImage(
  dataUrl: string
): { mimeType: string; base64Data: string; sizeBytes: number } | null {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const base64Data = match[2];
  const sizeBytes = Math.floor((base64Data.length * 3) / 4);
  return { mimeType, base64Data, sizeBytes };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '25mb' }));

  // Initialize additive schema extensions when DATABASE_URL is present
  if (isDatabaseConfigured()) {
    try {
      await ensureSchemaExtensions();
      console.log('Supabase Postgres connected and schema extensions verified.');
    } catch (err) {
      console.error('Database initialization warning:', err instanceof Error ? err.message : err);
    }
  }

  // --- Health & Status ---
  app.get('/api/health', async (_req: Request, res: Response) => {
    const dbStatus = isDatabaseConfigured()
      ? await testDatabaseConnection()
      : { connected: false, hasVector: false, error: 'DATABASE_URL not configured' };

    res.json({
      status: dbStatus.connected ? 'ok' : 'degraded',
      database: dbStatus,
      geminiConfigured: isGeminiConfigured(),
      embeddingModel: AI_CONFIG.embeddingModel,
      analysisModelDefault: AI_CONFIG.analysisModel,
      forexFactoryConfigured: true,
      forexFactorySync: getForexFactorySyncState(),
      myfxbookConfigured: false,
      githubConfigured: Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_REPO_URL),
    });
  });

  app.get('/api/ai/health-check', async (_req: Request, res: Response) => {
    try {
      const settings = await loadAppSettings();
      const result = await pingGeminiHealth(settings.analysisModel);
      res.status(result.ok ? 200 : 503).json(result);
    } catch (err) {
      res.status(503).json({
        ok: false,
        model: AI_CONFIG.analysisModel,
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Health check failed',
      });
    }
  });

  // --- Saved Analysis Templates ---
  app.get('/api/analysis-templates', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        'SELECT template_id, name, instrument_id, contract, price_feed, session_label, timezone, default_notes, created_at FROM public.analysis_templates ORDER BY created_at DESC'
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/analysis-templates', async (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      instrument_id: z.string().trim().min(1).max(20),
      contract: z.string().trim().max(40).optional().nullable(),
      price_feed: z.string().trim().max(60).optional().nullable(),
      session_label: z.string().trim().max(60).optional().nullable(),
      timezone: z.string().trim().min(1).max(60).default('America/New_York'),
      default_notes: z.string().trim().max(2000).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid template payload.' });
      return;
    }
    try {
      const d = parsed.data;
      const db = getPool();
      const result = await db.query(
        `INSERT INTO public.analysis_templates
         (name, instrument_id, contract, price_feed, session_label, timezone, default_notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *`,
        [
          d.name,
          d.instrument_id,
          d.contract || null,
          d.price_feed || null,
          d.session_label || null,
          d.timezone,
          d.default_notes || null,
        ]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/analysis-templates/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid template ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query(
        'DELETE FROM public.analysis_templates WHERE template_id = $1 RETURNING template_id',
        [id]
      );
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Template not found.' });
        return;
      }
      res.json({ deleted: true, template_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Instruments ---
  app.get('/api/instruments', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        'SELECT instrument_id, name, asset_type, exchange, tick_size::float8, point_value::float8, tick_value::float8, timezone FROM public.instruments ORDER BY instrument_id ASC'
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/instruments', async (req: Request, res: Response) => {
    const schema = z.object({
      instrument_id: z.string().trim().min(1).max(20).toUpperCase(),
      name: z.string().trim().min(1).max(100),
      asset_type: z.string().trim().min(1).max(50).default('futures'),
      exchange: z.string().trim().max(50).optional().default('CME'),
      tick_size: z.number().positive(),
      point_value: z.number().positive(),
      tick_value: z.number().positive(),
      timezone: z.string().trim().min(1).max(60).default('America/New_York'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid instrument payload' });
      return;
    }
    try {
      const d = parsed.data;
      const db = getPool();
      const result = await db.query(
        `INSERT INTO public.instruments (instrument_id, name, asset_type, exchange, tick_size, point_value, tick_value, timezone)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING instrument_id, name, asset_type, exchange, tick_size::float8, point_value::float8, tick_value::float8, timezone`,
        [d.instrument_id, d.name, d.asset_type, d.exchange, d.tick_size, d.point_value, d.tick_value, d.timezone]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- OHLC Deterministic CSV Parser ---
  app.post('/api/ohlc/parse', (req: Request, res: Response) => {
    const schema = z.object({ csvText: z.string().min(1).max(2_000_000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide non-empty CSV text.' });
      return;
    }
    try {
      const summary = parseOhlcCsv(parsed.data.csvText);
      res.json(summary);
    } catch (err) {
      sendError(res, err, 400);
    }
  });

  // --- Dashboard (live Postgres aggregates) ---
  app.get('/api/dashboard', async (req: Request, res: Response) => {
    try {
      const period = typeof req.query.period === 'string' ? req.query.period : 'ALL';
      const cutoff = getDateCutoff(period);
      const db = getPool();

      const tradesRes = cutoff
        ? await db.query(
            `SELECT trade_id, instrument_id, setup_type, direction, execution_status,
                    result_r::float8, result_usd::float8, trade_date
             FROM public.journal_trades
             WHERE trade_date >= $1
             ORDER BY trade_date ASC`,
            [cutoff]
          )
        : await db.query(
            `SELECT trade_id, instrument_id, setup_type, direction, execution_status,
                    result_r::float8, result_usd::float8, trade_date
             FROM public.journal_trades
             ORDER BY trade_date ASC`
          );

      const metrics = computePerformanceMetrics(tradesRes.rows as TradeAnalyticsRow[]);

      const recentAnalysesRes = await db.query(
        `SELECT s.analysis_id, s.instrument_id, s.contract, s.analysis_time_utc, s.session_label,
                s.status, o.bias, o.setup_status, o.decision,
                p.side, p.plan_id, p.entry_min::float8, p.entry_max::float8, p.stop_loss::float8
         FROM public.analysis_sessions s
         LEFT JOIN LATERAL (
           SELECT bias, setup_status, decision, generated_at
           FROM public.analysis_outputs
           WHERE analysis_id = s.analysis_id
           ORDER BY generated_at DESC LIMIT 1
         ) o ON true
         LEFT JOIN LATERAL (
           SELECT plan_id, side, entry_min, entry_max, stop_loss
           FROM public.trade_plans
           WHERE analysis_id = s.analysis_id
           ORDER BY created_at DESC LIMIT 1
         ) p ON true
         ORDER BY s.analysis_time_utc DESC
         LIMIT 6`
      );

      const recentTradesRes = await db.query(
        `SELECT trade_id, plan_id, instrument_id, direction, setup_type, execution_status,
                actual_entry::float8, actual_exit::float8, result_r::float8, result_usd::float8,
                trade_date, notes
         FROM public.journal_trades
         ORDER BY trade_date DESC
         LIMIT 6`
      );

      const countsRes = await db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.analysis_sessions) AS total_analyses,
          (SELECT COUNT(*)::int FROM public.approved_sources WHERE approval_status = 'approved') AS approved_sources,
          (SELECT COUNT(*)::int FROM public.knowledge_chunks WHERE approval_status = 'approved') AS approved_chunks,
          (SELECT COUNT(*)::int FROM public.evaluations) AS total_evaluations
      `);

      res.json({
        period,
        metrics,
        counts: countsRes.rows[0],
        recentAnalyses: recentAnalysesRes.rows,
        recentTrades: recentTradesRes.rows,
        geminiConfigured: isGeminiConfigured(),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Analyses (Immutable predictions + real Gemini + RAG + deterministic R:R) ---
  app.get('/api/analyses', async (req: Request, res: Response) => {
    try {
      const db = getPool();
      const instrument = typeof req.query.instrument === 'string' && req.query.instrument !== 'ALL' ? req.query.instrument : null;
      const decision = typeof req.query.decision === 'string' && req.query.decision !== 'ALL' ? req.query.decision : null;
      const bias = typeof req.query.bias === 'string' && req.query.bias !== 'ALL' ? req.query.bias : null;
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

      const params: unknown[] = [];
      const where: string[] = [];

      if (instrument) {
        params.push(instrument);
        where.push(`s.instrument_id = $${params.length}`);
      }
      if (decision) {
        params.push(decision);
        where.push(`o.decision = $${params.length}`);
      }
      if (bias) {
        params.push(bias);
        where.push(`o.bias = $${params.length}`);
      }
      if (q) {
        params.push(`%${q}%`);
        where.push(
          `(s.instrument_id ILIKE $${params.length} OR COALESCE(s.notes,'') ILIKE $${params.length} OR COALESCE(o.setup_status,'') ILIKE $${params.length} OR COALESCE(s.session_label,'') ILIKE $${params.length})`
        );
      }

      const sql = `
        SELECT s.analysis_id, s.instrument_id, s.contract, s.price_feed, s.analysis_time_utc,
               s.timezone, s.session_label, s.notes, s.model_version, s.prompt_version,
               s.rule_version, s.status, s.created_at,
               o.output_id, o.bias, o.setup_status, o.decision, o.cost_usd::float8,
               o.tokens_in, o.tokens_out, o.latency_ms,
               p.plan_id, p.side, p.entry_min::float8, p.entry_max::float8, p.stop_loss::float8,
               p.target_1::float8, p.target_2::float8, p.target_3::float8, p.risk_reward_json,
               (SELECT COUNT(*)::int FROM public.evaluations e WHERE e.analysis_id = s.analysis_id) AS evaluation_count
        FROM public.analysis_sessions s
        LEFT JOIN LATERAL (
          SELECT * FROM public.analysis_outputs
          WHERE analysis_id = s.analysis_id
          ORDER BY generated_at DESC LIMIT 1
        ) o ON true
        LEFT JOIN LATERAL (
          SELECT * FROM public.trade_plans
          WHERE analysis_id = s.analysis_id
          ORDER BY created_at DESC LIMIT 1
        ) p ON true
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY s.analysis_time_utc DESC
        LIMIT 100
      `;

      const result = await db.query(sql, params);
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/analyses/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid analysis ID format.' });
      return;
    }
    try {
      const db = getPool();
      const sessionRes = await db.query(
        'SELECT * FROM public.analysis_sessions WHERE analysis_id = $1',
        [id]
      );
      if (sessionRes.rowCount === 0) {
        res.status(404).json({ error: 'Analysis session not found.' });
        return;
      }

      const [outputsRes, plansRes, chartsRes, marketDataRes, evalsRes, tradesRes] = await Promise.all([
        db.query('SELECT * FROM public.analysis_outputs WHERE analysis_id = $1 ORDER BY generated_at DESC', [id]),
        db.query('SELECT * FROM public.trade_plans WHERE analysis_id = $1 ORDER BY created_at DESC', [id]),
        db.query(
          `SELECT c.chart_id, c.timeframe, c.file_reference, c.sha256, c.capture_time_utc,
                  c.data_source, c.resolution, c.validation_status, c.created_at,
                  EXISTS(SELECT 1 FROM public.chart_image_blobs b WHERE b.chart_id = c.chart_id) AS has_image
           FROM public.chart_inputs c
           WHERE c.analysis_id = $1
           ORDER BY c.created_at ASC`,
          [id]
        ),
        db.query('SELECT * FROM public.market_data_inputs WHERE analysis_id = $1 ORDER BY created_at ASC', [id]),
        db.query('SELECT * FROM public.evaluations WHERE analysis_id = $1 ORDER BY evaluated_at DESC', [id]),
        db.query(
          `SELECT j.* FROM public.journal_trades j
           JOIN public.trade_plans p ON p.plan_id = j.plan_id
           WHERE p.analysis_id = $1
           ORDER BY j.trade_date DESC`,
          [id]
        ),
      ]);

      res.json({
        session: sessionRes.rows[0],
        outputs: outputsRes.rows,
        plans: plansRes.rows,
        charts: chartsRes.rows,
        marketDataInputs: marketDataRes.rows,
        evaluations: evalsRes.rows,
        linkedTrades: tradesRes.rows,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/analyses/:analysisId/charts/:chartId/image', async (req: Request, res: Response) => {
    const { analysisId, chartId } = req.params;
    if (!UUID_REGEX.test(analysisId) || !UUID_REGEX.test(chartId)) {
      res.status(400).json({ error: 'Invalid analysis or chart ID.' });
      return;
    }
    try {
      const db = getPool();
      const result = await db.query(
        `SELECT b.mime_type, b.image_base64
         FROM public.chart_image_blobs b
         JOIN public.chart_inputs c ON c.chart_id = b.chart_id
         WHERE b.chart_id = $1 AND c.analysis_id = $2`,
        [chartId, analysisId]
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Chart image not found.' });
        return;
      }
      const { mime_type, image_base64 } = result.rows[0] as { mime_type: string; image_base64: string };
      const buf = Buffer.from(image_base64, 'base64');
      const safeMime =
        mime_type === 'image/png' || mime_type === 'image/jpeg' || mime_type === 'image/webp'
          ? mime_type
          : 'application/octet-stream';
      res.setHeader('Content-Type', safeMime);
      res.setHeader('Content-Length', String(buf.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(buf);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/analyses', async (req: Request, res: Response) => {
    const schema = z.object({
      instrument_id: z.string().trim().min(1).max(20),
      contract: z.string().trim().max(40).optional().default(''),
      price_feed: z.string().trim().max(60).optional().default(''),
      analysis_time_utc: z.string().trim().optional(),
      timezone: z.string().trim().min(1).max(60).default('America/New_York'),
      session_label: z.string().trim().max(60).optional().default('NY AM Killzone'),
      notes: z.string().trim().max(4000).optional().default(''),
      charts: z
        .array(
          z.object({
            timeframe: z.enum(REQUIRED_TIMEFRAMES),
            fileName: z.string().trim().max(150).optional().default('chart.png'),
            dataUrl: z.string().min(20),
          })
        )
        .max(7)
        .default([]),
      ohlcCsv: z.string().max(2_000_000).optional().default(''),
      ohlcTimeframe: z.string().trim().max(20).optional().default('5m'),
      includeEconomicEvents: z.boolean().optional().default(true),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid analysis request.' });
      return;
    }

    if (!isGeminiConfigured()) {
      sendError(res, new GeminiNotConfiguredError());
      return;
    }

    const body = parsed.data;
    const db = getPool();

    try {
      const instRes = await db.query(
        'SELECT instrument_id, name, tick_size::float8, point_value::float8, tick_value::float8 FROM public.instruments WHERE instrument_id = $1',
        [body.instrument_id]
      );
      if (instRes.rowCount === 0) {
        res.status(400).json({ error: `Instrument "${body.instrument_id}" not found in database.` });
        return;
      }
      const instrument = instRes.rows[0] as InstrumentSpec & { name: string };

      // Validate and decode images
      const chartPayloads: Array<ChartImagePayload & { fileName: string; sha256: string; sizeBytes: number }> = [];
      for (const c of body.charts) {
        const decoded = parseDataUrlImage(c.dataUrl);
        if (!decoded) {
          res.status(400).json({
            error: `Invalid image format for ${c.timeframe} chart. Please upload PNG, JPEG, or WebP images.`,
          });
          return;
        }
        chartPayloads.push({
          timeframe: c.timeframe,
          mimeType: decoded.mimeType,
          base64Data: decoded.base64Data,
          fileName: c.fileName,
          sha256: sha256Hex(decoded.base64Data),
          sizeBytes: decoded.sizeBytes,
        });
      }

      const providedTfs = new Set(chartPayloads.map((c) => c.timeframe));
      const missingTimeframes = REQUIRED_TIMEFRAMES.filter((tf) => !providedTfs.has(tf));

      // Deterministic OHLC CSV parsing if provided
      let ohlcSummaryText: string | null = null;
      let ohlcSummaryObj: ReturnType<typeof parseOhlcCsv> | null = null;
      if (body.ohlcCsv.trim()) {
        try {
          ohlcSummaryObj = parseOhlcCsv(body.ohlcCsv);
          const recentStr = ohlcSummaryObj.recentRows
            .slice(-12)
            .map((r) => `${r.timestamp}: O=${r.open} H=${r.high} L=${r.low} C=${r.close}`)
            .join('\n');
          ohlcSummaryText = [
            `Rows: ${ohlcSummaryObj.rowCount} (${ohlcSummaryObj.startTimestamp} to ${ohlcSummaryObj.endTimestamp})`,
            `Period High: ${ohlcSummaryObj.periodHigh} | Period Low: ${ohlcSummaryObj.periodLow} | First Open: ${ohlcSummaryObj.firstOpen} | Last Close: ${ohlcSummaryObj.lastClose} | Net Change: ${ohlcSummaryObj.netChange} | Avg Bar Range: ${ohlcSummaryObj.averageRange}`,
            `Validation Issues: ${ohlcSummaryObj.validationIssues.length === 0 ? 'None' : ohlcSummaryObj.validationIssues.join('; ')}`,
            `Latest Bars:\n${recentStr}`,
          ].join('\n');
        } catch (err) {
          res.status(400).json({ error: `OHLC CSV Error: ${err instanceof Error ? err.message : 'invalid CSV'}` });
          return;
        }
      }

      const analysisTimeUtc = body.analysis_time_utc && !Number.isNaN(Date.parse(body.analysis_time_utc))
        ? new Date(body.analysis_time_utc).toISOString()
        : new Date().toISOString();

      // Load economic events around the session date if requested
      let economicEventsText: string | null = null;
      if (body.includeEconomicEvents) {
        const startWin = new Date(new Date(analysisTimeUtc).getTime() - 24 * 60 * 60 * 1000).toISOString();
        const endWin = new Date(new Date(analysisTimeUtc).getTime() + 48 * 60 * 60 * 1000).toISOString();
        const evRes = await db.query(
          `SELECT event_time_utc, currency, title, impact, actual_value, forecast_value, previous_value, source
           FROM public.economic_events
           WHERE event_time_utc BETWEEN $1 AND $2
           ORDER BY CASE impact WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END, event_time_utc ASC
           LIMIT 30`,
          [startWin, endWin]
        );
        if ((evRes.rowCount ?? 0) > 0) {
          economicEventsText = evRes.rows
            .map(
              (e) =>
                `${new Date(e.event_time_utc).toISOString()} [${e.impact}] ${e.currency} ${e.title} (Forecast: ${e.forecast_value ?? 'n/a'}, Prev: ${e.previous_value ?? 'n/a'}, Actual: ${e.actual_value ?? 'n/a'}) [source: ${e.source}]`
            )
            .join('\n');
        }
      }

      const settings = await loadAppSettings();

      // Retrieve approved RAG chunks only
      const ragQuery = `${body.instrument_id} ICT top-down ${body.session_label} liquidity FVG order block market structure ${body.notes}`;
      const rag = await retrieveRelevantChunks(ragQuery, 6, settings.customPricing);

      // Reserve session ID first so usage logs can link to it
      const client = await db.connect();
      let analysisId = '';
      try {
        await client.query('BEGIN');
        const sessRes = await client.query(
          `INSERT INTO public.analysis_sessions
           (instrument_id, contract, price_feed, analysis_time_utc, timezone, session_label, notes, model_version, prompt_version, rule_version, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'validated')
           RETURNING analysis_id`,
          [
            body.instrument_id,
            body.contract || body.instrument_id,
            body.price_feed || 'user-supplied',
            analysisTimeUtc,
            body.timezone,
            body.session_label,
            body.notes,
            settings.analysisModel,
            AI_CONFIG.promptVersion,
            AI_CONFIG.ruleVersion,
          ]
        );
        analysisId = sessRes.rows[0].analysis_id as string;

        for (const ch of chartPayloads) {
          const chIns = await client.query(
            `INSERT INTO public.chart_inputs
             (analysis_id, timeframe, file_reference, sha256, capture_time_utc, data_source, resolution, validation_status)
             VALUES ($1,$2,$3,$4,$5,'user_upload',$6,'validated')
             RETURNING chart_id`,
            [analysisId, ch.timeframe, ch.fileName, ch.sha256, analysisTimeUtc, `${ch.sizeBytes} bytes (${ch.mimeType})`]
          );
          const insertedChartId = chIns.rows[0].chart_id as string;
          await client.query(
            `INSERT INTO public.chart_image_blobs (chart_id, mime_type, image_base64, byte_size)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (chart_id) DO NOTHING`,
            [insertedChartId, ch.mimeType, ch.base64Data, ch.sizeBytes]
          );
        }

        if (ohlcSummaryObj) {
          await client.query(
            `INSERT INTO public.market_data_inputs
             (analysis_id, format, source, timeframe, timestamp_start_utc, timestamp_end_utc, file_reference, sha256, validation_status)
             VALUES ($1,'csv','user_upload',$2,$3,$4,$5,$6,$7)`,
            [
              analysisId,
              body.ohlcTimeframe,
              !Number.isNaN(Date.parse(ohlcSummaryObj.startTimestamp))
                ? new Date(ohlcSummaryObj.startTimestamp).toISOString()
                : null,
              !Number.isNaN(Date.parse(ohlcSummaryObj.endTimestamp))
                ? new Date(ohlcSummaryObj.endTimestamp).toISOString()
                : null,
              `${ohlcSummaryObj.rowCount} rows`,
              sha256Hex(body.ohlcCsv),
              ohlcSummaryObj.validationIssues.length === 0 ? 'validated' : 'warnings',
            ]
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      // Run real Gemini multimodal analysis
      const aiResult = await runTopDownIctAnalysis({
        analysisId,
        instrument: `${instrument.instrument_id} (${instrument.name})`,
        contract: body.contract || instrument.instrument_id,
        priceFeed: body.price_feed || 'user-supplied',
        analysisTimeUtc,
        timezone: body.timezone,
        sessionLabel: body.session_label,
        notes: body.notes,
        missingTimeframes: [...missingTimeframes],
        charts: chartPayloads.map((c) => ({
          timeframe: c.timeframe,
          mimeType: c.mimeType,
          base64Data: c.base64Data,
        })),
        ohlcSummaryText,
        economicEventsText,
        ragChunks: rag.chunks,
        modelOverride: settings.analysisModel,
        customPricing: settings.customPricing,
      });

      const out = aiResult.output;

      // Deterministic Risk/Reward math if a VALID_SETUP has entry & stop prices
      let rrComputation: ReturnType<typeof computeRiskReward> | null = null;
      const entryMin = out.entry?.min ?? null;
      const entryMax = out.entry?.max ?? entryMin;
      const stopLoss = out.stop_loss ?? null;
      const side = out.side;

      if (
        out.analysis_status === 'VALID_SETUP' &&
        side &&
        entryMin !== null &&
        stopLoss !== null
      ) {
        const numericTargets = out.take_profit_levels
          .filter((t): t is { label: string; price: number; rationale: string } => typeof t.price === 'number')
          .map((t) => ({ label: t.label, price: t.price }));
        rrComputation = computeRiskReward({
          side,
          entryMin,
          entryMax,
          stopLoss,
          targets: numericTargets,
          instrument,
        });
      }

      // Save immutable output + optional trade plan
      const finalSessionStatus =
        out.analysis_status === 'VALID_SETUP'
          ? 'analyzed'
          : out.analysis_status === 'NO_TRADE'
            ? 'no_trade'
            : 'insufficient_data';

      const dbClient = await db.connect();
      let savedOutput: Record<string, unknown> = {};
      let savedPlan: Record<string, unknown> | null = null;

      try {
        await dbClient.query('BEGIN');

        await dbClient.query(
          'UPDATE public.analysis_sessions SET status = $1 WHERE analysis_id = $2',
          [finalSessionStatus, analysisId]
        );

        const scenariosPayload = {
          higher_timeframe_context: out.higher_timeframe_context,
          market_structure: out.market_structure,
          liquidity_observations: out.liquidity_observations,
          pd_arrays: out.pd_arrays,
          intermediate_timeframe_analysis: out.intermediate_timeframe_analysis,
          lower_timeframe_confirmation: out.lower_timeframe_confirmation,
          setup_type: out.setup_type,
          invalidation_conditions: out.invalidation_conditions,
          reasoning: out.reasoning,
          knowledge_sources: out.knowledge_sources,
          bullish_scenario: out.bullish_scenario,
          bearish_scenario: out.bearish_scenario,
          exit_guidance: out.exit_guidance,
          retrieval_mode: rag.mode,
          retrieved_sources: rag.chunks.map((c) => ({
            chunk_id: c.chunk_id,
            source_title: c.source_title,
            lesson_title: c.lesson_title,
            creator: c.creator,
            lesson_url: c.lesson_url,
            knowledge_label: c.knowledge_label,
          })),
        };

        const outRes = await dbClient.query(
          `INSERT INTO public.analysis_outputs
           (analysis_id, stage, bias, setup_status, evidence_for, evidence_against, missing_data, scenarios_json, retrieved_chunk_ids, model_version, prompt_version, rule_version, tokens_in, tokens_out, cost_usd, latency_ms, decision)
           VALUES ($1,'top_down',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           RETURNING *`,
          [
            analysisId,
            out.directional_bias,
            out.setup_type || out.analysis_status,
            JSON.stringify(out.evidence_for),
            JSON.stringify(out.evidence_against),
            JSON.stringify(out.missing_information),
            JSON.stringify(scenariosPayload),
            rag.chunks.map((c) => c.chunk_id),
            aiResult.modelId,
            AI_CONFIG.promptVersion,
            AI_CONFIG.ruleVersion,
            aiResult.tokensIn,
            aiResult.tokensOut,
            aiResult.costUsd,
            aiResult.latencyMs,
            out.analysis_status,
          ]
        );
        savedOutput = outRes.rows[0];

        if (out.analysis_status === 'VALID_SETUP' && side && entryMin !== null && stopLoss !== null) {
          const tpPrices = out.take_profit_levels
            .map((t) => t.price)
            .filter((p): p is number => typeof p === 'number');
          const planRes = await dbClient.query(
            `INSERT INTO public.trade_plans
             (analysis_id, side, entry_min, entry_max, stop_loss, target_1, target_2, target_3, invalidation, risk_reward_json, rationale, validation_errors)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             RETURNING *`,
            [
              analysisId,
              side,
              entryMin,
              entryMax,
              stopLoss,
              tpPrices[0] ?? null,
              tpPrices[1] ?? null,
              tpPrices[2] ?? null,
              out.invalidation_conditions.join(' | '),
              JSON.stringify(rrComputation ?? {}),
              out.reasoning,
              JSON.stringify(rrComputation?.validationErrors ?? []),
            ]
          );
          savedPlan = planRes.rows[0];
        }

        await dbClient.query('COMMIT');
      } catch (err) {
        await dbClient.query('ROLLBACK');
        throw err;
      } finally {
        dbClient.release();
      }

      res.status(201).json({
        analysisId,
        status: finalSessionStatus,
        output: savedOutput,
        plan: savedPlan,
        rrComputation,
        parsedOutput: out,
        retrievedSources: rag.chunks,
        retrievalMode: rag.mode,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Separate Evaluation Record (never alters original predictions) ---
  app.post('/api/analyses/:id/evaluations', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid analysis ID.' });
      return;
    }
    const schema = z.object({
      dataset_split: z.enum(['dev', 'val', 'forward']).default('forward'),
      outcome: z.string().trim().min(1).max(80),
      target_sequence: z.string().trim().max(100).optional().nullable(),
      stop_sequence: z.string().trim().max(100).optional().nullable(),
      price_error_ticks: z.number().optional().nullable(),
      rule_adherence: z.string().trim().max(80).optional().nullable(),
      no_trade_quality: z.string().trim().max(80).optional().nullable(),
      review_notes: z.string().trim().max(2000).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid evaluation payload.' });
      return;
    }
    try {
      const db = getPool();
      const exists = await db.query('SELECT 1 FROM public.analysis_sessions WHERE analysis_id = $1', [id]);
      if (exists.rowCount === 0) {
        res.status(404).json({ error: 'Analysis session not found.' });
        return;
      }
      const d = parsed.data;
      const result = await db.query(
        `INSERT INTO public.evaluations
         (analysis_id, dataset_split, outcome, target_sequence, stop_sequence, price_error_ticks, rule_adherence, no_trade_quality, review_notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING *`,
        [
          id,
          d.dataset_split,
          d.outcome,
          d.target_sequence ?? null,
          d.stop_sequence ?? null,
          d.price_error_ticks ?? null,
          d.rule_adherence ?? null,
          d.no_trade_quality ?? null,
          d.review_notes,
        ]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/evaluations/export', async (req: Request, res: Response) => {
    try {
      const format = req.query.format === 'json' ? 'json' : 'csv';
      const db = getPool();
      const result = await db.query(
        `SELECT e.evaluation_id, e.analysis_id, s.instrument_id, s.session_label,
                o.decision AS ai_decision, o.bias AS ai_bias, e.dataset_split,
                e.outcome, e.target_sequence, e.stop_sequence, e.price_error_ticks::float8,
                e.rule_adherence, e.no_trade_quality, e.review_notes, e.evaluated_at
         FROM public.evaluations e
         JOIN public.analysis_sessions s ON s.analysis_id = e.analysis_id
         LEFT JOIN LATERAL (
           SELECT decision, bias FROM public.analysis_outputs
           WHERE analysis_id = e.analysis_id ORDER BY generated_at DESC LIMIT 1
         ) o ON true
         ORDER BY e.evaluated_at DESC`
      );
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', 'attachment; filename="ict-evaluations.json"');
        res.send(JSON.stringify(result.rows, null, 2));
        return;
      }
      const headers = [
        'evaluation_id',
        'analysis_id',
        'instrument_id',
        'session_label',
        'ai_decision',
        'ai_bias',
        'dataset_split',
        'outcome',
        'target_sequence',
        'stop_sequence',
        'price_error_ticks',
        'rule_adherence',
        'no_trade_quality',
        'review_notes',
        'evaluated_at',
      ];
      const csv = buildCsv(
        headers,
        result.rows.map((r) => headers.map((h) => r[h]))
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="ict-evaluations.csv"');
      res.send(csv);
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Trading Journal (separate manual execution records) ---
  app.get('/api/journal', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        `SELECT j.trade_id, j.plan_id, j.instrument_id, j.direction, j.setup_type, j.session_label,
                j.execution_status, j.actual_entry::float8, j.actual_exit::float8,
                j.planned_stop_loss::float8, j.partial_exits_json, j.fees_usd::float8,
                j.slippage_ticks::float8, j.result_r::float8, j.result_usd::float8,
                j.quantity::float8, j.notes, j.trade_date, j.recorded_at,
                p.analysis_id, p.side AS plan_side, p.entry_min::float8 AS plan_entry_min,
                p.entry_max::float8 AS plan_entry_max, p.stop_loss::float8 AS plan_stop_loss,
                p.target_1::float8 AS plan_target_1
         FROM public.journal_trades j
         LEFT JOIN public.trade_plans p ON p.plan_id = j.plan_id
         ORDER BY j.trade_date DESC, j.recorded_at DESC`
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  const journalPayloadSchema = z.object({
    plan_id: z.string().uuid().optional().nullable(),
    instrument_id: z.string().trim().min(1).max(20),
    direction: z.enum(['LONG', 'SHORT']),
    setup_type: z.string().trim().max(100).optional().default(''),
    session_label: z.string().trim().max(60).optional().default(''),
    execution_status: z.enum(['TAKEN', 'SKIPPED', 'MISSED', 'CANCELLED']).default('TAKEN'),
    actual_entry: z.number().finite().optional().nullable(),
    actual_exit: z.number().finite().optional().nullable(),
    planned_stop_loss: z.number().finite().optional().nullable(),
    partial_exits: z
      .array(
        z.object({
          price: z.number().finite(),
          percent: z.number().min(0).max(100),
          note: z.string().max(120).optional(),
        })
      )
      .optional()
      .default([]),
    fees_usd: z.number().min(0).max(10000).optional().default(0),
    slippage_ticks: z.number().min(-500).max(500).optional().default(0),
    quantity: z.number().positive().max(10000).optional().default(1),
    trade_date: z.string().optional(),
    notes: z.string().max(3000).optional().default(''),
  });

  app.post('/api/journal', async (req: Request, res: Response) => {
    const parsed = journalPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal entry.' });
      return;
    }
    const d = parsed.data;
    try {
      const db = getPool();
      const instRes = await db.query(
        'SELECT point_value::float8 FROM public.instruments WHERE instrument_id = $1',
        [d.instrument_id]
      );
      if (instRes.rowCount === 0) {
        res.status(400).json({ error: `Instrument "${d.instrument_id}" does not exist.` });
        return;
      }
      const pointValue = Number(instRes.rows[0].point_value);

      let resultR: number | null = null;
      let resultUsd: number | null = null;
      if (d.execution_status === 'TAKEN' && d.actual_entry !== null && d.actual_entry !== undefined) {
        const calc = computeTradeResult({
          direction: d.direction,
          actualEntry: d.actual_entry,
          plannedStopLoss: d.planned_stop_loss,
          partialExits: d.partial_exits,
          actualExit: d.actual_exit,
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

      const result = await db.query(
        `INSERT INTO public.journal_trades
         (plan_id, instrument_id, direction, setup_type, session_label, execution_status,
          actual_entry, actual_exit, planned_stop_loss, partial_exits_json, fees_usd,
          slippage_ticks, result_r, result_usd, quantity, trade_date, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          d.plan_id ?? null,
          d.instrument_id,
          d.direction,
          d.setup_type || null,
          d.session_label || null,
          d.execution_status,
          d.actual_entry ?? null,
          d.actual_exit ?? null,
          d.planned_stop_loss ?? null,
          JSON.stringify(d.partial_exits),
          d.fees_usd,
          d.slippage_ticks,
          resultR,
          resultUsd,
          d.quantity,
          tradeDate,
          d.notes,
        ]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.patch('/api/journal/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid trade ID.' });
      return;
    }
    const parsed = journalPayloadSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal update.' });
      return;
    }
    try {
      const db = getPool();
      const existingRes = await db.query('SELECT * FROM public.journal_trades WHERE trade_id = $1', [id]);
      if (existingRes.rowCount === 0) {
        res.status(404).json({ error: 'Journal trade not found.' });
        return;
      }
      const ex = existingRes.rows[0];
      const d = parsed.data;

      const instrumentId = d.instrument_id ?? ex.instrument_id;
      const direction = (d.direction ?? ex.direction) as 'LONG' | 'SHORT';
      const executionStatus = d.execution_status ?? ex.execution_status;
      const actualEntry = d.actual_entry !== undefined ? d.actual_entry : ex.actual_entry !== null ? Number(ex.actual_entry) : null;
      const actualExit = d.actual_exit !== undefined ? d.actual_exit : ex.actual_exit !== null ? Number(ex.actual_exit) : null;
      const plannedStopLoss = d.planned_stop_loss !== undefined ? d.planned_stop_loss : ex.planned_stop_loss !== null ? Number(ex.planned_stop_loss) : null;
      const partialExits = d.partial_exits ?? (Array.isArray(ex.partial_exits_json) ? ex.partial_exits_json : []);
      const feesUsd = d.fees_usd ?? Number(ex.fees_usd ?? 0);
      const slippageTicks = d.slippage_ticks ?? Number(ex.slippage_ticks ?? 0);
      const quantity = d.quantity ?? Number(ex.quantity ?? 1);
      const setupType = d.setup_type !== undefined ? d.setup_type : ex.setup_type;
      const sessionLabel = d.session_label !== undefined ? d.session_label : ex.session_label;
      const notes = d.notes !== undefined ? d.notes : ex.notes;
      const tradeDate =
        d.trade_date && !Number.isNaN(Date.parse(d.trade_date))
          ? new Date(d.trade_date).toISOString()
          : ex.trade_date;

      const instRes = await db.query(
        'SELECT point_value::float8 FROM public.instruments WHERE instrument_id = $1',
        [instrumentId]
      );
      const pointValue = instRes.rowCount ? Number(instRes.rows[0].point_value) : null;

      let resultR: number | null = null;
      let resultUsd: number | null = null;
      if (executionStatus === 'TAKEN' && actualEntry !== null) {
        const calc = computeTradeResult({
          direction,
          actualEntry,
          plannedStopLoss,
          partialExits,
          actualExit,
          feesUsd,
          quantity,
          pointValue,
        });
        resultR = calc.resultR;
        resultUsd = calc.resultUsd;
      }

      const upd = await db.query(
        `UPDATE public.journal_trades
         SET instrument_id = $1, direction = $2, setup_type = $3, session_label = $4,
             execution_status = $5, actual_entry = $6, actual_exit = $7, planned_stop_loss = $8,
             partial_exits_json = $9, fees_usd = $10, slippage_ticks = $11,
             result_r = $12, result_usd = $13, quantity = $14, trade_date = $15, notes = $16
         WHERE trade_id = $17
         RETURNING *`,
        [
          instrumentId,
          direction,
          setupType,
          sessionLabel,
          executionStatus,
          actualEntry,
          actualExit,
          plannedStopLoss,
          JSON.stringify(partialExits),
          feesUsd,
          slippageTicks,
          resultR,
          resultUsd,
          quantity,
          tradeDate,
          notes,
          id,
        ]
      );
      res.json(upd.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/journal/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid trade ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query('DELETE FROM public.journal_trades WHERE trade_id = $1 RETURNING trade_id', [id]);
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Journal trade not found.' });
        return;
      }
      res.json({ deleted: true, trade_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/journal/export', async (req: Request, res: Response) => {
    try {
      const format = req.query.format === 'json' ? 'json' : 'csv';
      const db = getPool();
      const result = await db.query(
        `SELECT trade_id, plan_id, instrument_id, direction, setup_type, session_label,
                execution_status, actual_entry::float8, actual_exit::float8,
                planned_stop_loss::float8, fees_usd::float8, slippage_ticks::float8,
                quantity::float8, result_r::float8, result_usd::float8,
                trade_date, notes, recorded_at
         FROM public.journal_trades
         ORDER BY trade_date DESC, recorded_at DESC`
      );
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', 'attachment; filename="ict-trading-journal.json"');
        res.send(JSON.stringify(result.rows, null, 2));
        return;
      }
      const headers = [
        'trade_id',
        'trade_date',
        'instrument_id',
        'direction',
        'execution_status',
        'setup_type',
        'session_label',
        'quantity',
        'actual_entry',
        'planned_stop_loss',
        'actual_exit',
        'fees_usd',
        'slippage_ticks',
        'result_r',
        'result_usd',
        'notes',
      ];
      const csv = buildCsv(
        headers,
        result.rows.map((r) => headers.map((h) => r[h]))
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="ict-trading-journal.csv"');
      res.send(csv);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/journal/import-csv', async (req: Request, res: Response) => {
    const schema = z.object({ csvText: z.string().min(1).max(2_000_000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide non-empty CSV text.' });
      return;
    }
    try {
      const rows = parseCsvRows(parsed.data.csvText);
      if (rows.length < 2) {
        res.status(400).json({ error: 'CSV must include a header row and at least one trade row.' });
        return;
      }
      const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'));
      const findCol = (aliases: string[]) =>
        headers.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));

      const idxDate = findCol(['trade_date', 'date', 'time', 'entry_time', 'timestamp']);
      const idxInst = findCol(['instrument_id', 'instrument', 'symbol', 'contract', 'ticker']);
      const idxDir = findCol(['direction', 'side', 'action', 'type']);
      const idxEntry = findCol(['actual_entry', 'entry_price', 'entry', 'buyprice', 'buy_price', 'open']);
      const idxExit = findCol(['actual_exit', 'exit_price', 'exit', 'sellprice', 'sell_price', 'close']);
      const idxStop = findCol(['planned_stop_loss', 'stop_loss', 'stop', 'sl']);
      const idxQty = findCol(['quantity', 'qty', 'contracts', 'size']);
      const idxFees = findCol(['fees_usd', 'fees', 'commission', 'comm']);
      const idxSetup = findCol(['setup_type', 'setup', 'strategy']);
      const idxSession = findCol(['session_label', 'session']);
      const idxStatus = findCol(['execution_status', 'status']);
      const idxNotes = findCol(['notes', 'comment', 'remarks']);

      const db = getPool();
      const instRes = await db.query(
        'SELECT instrument_id, point_value::float8 FROM public.instruments'
      );
      const instMap = new Map<string, number>();
      const instIds: string[] = [];
      for (const r of instRes.rows) {
        const id = String(r.instrument_id).toUpperCase();
        instMap.set(id, Number(r.point_value));
        instIds.push(id);
      }
      // Sort longest prefix first so MNQ matches before NQ and MES before ES
      instIds.sort((a, b) => b.length - a.length);

      const parseNum = (v: string | undefined): number | null => {
        if (!v) return null;
        const cleaned = v.replace(/[$,\s]/g, '');
        if (!cleaned) return null;
        const n = Number(cleaned);
        return Number.isFinite(n) ? n : null;
      };

      const matchInstrument = (raw: string): string | null => {
        const upper = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!upper) return null;
        if (instMap.has(upper)) return upper;
        for (const id of instIds) {
          if (upper.startsWith(id)) return id;
        }
        return null;
      };

      let imported = 0;
      let skipped = 0;
      const errors: string[] = [];

      for (let i = 1; i < rows.length; i++) {
        const r = rows[i];
        const rawInst = idxInst >= 0 ? r[idxInst] ?? '' : '';
        const instrumentId = matchInstrument(rawInst);
        if (!instrumentId) {
          skipped++;
          errors.push(`Row ${i + 1}: unknown instrument "${rawInst || '(blank)'}".`);
          continue;
        }

        const rawDir = (idxDir >= 0 ? r[idxDir] ?? '' : '').trim().toUpperCase();
        const direction: 'LONG' | 'SHORT' | null =
          rawDir.includes('SHORT') || rawDir === 'SELL' || rawDir === 'S'
            ? 'SHORT'
            : rawDir.includes('LONG') || rawDir === 'BUY' || rawDir === 'B'
              ? 'LONG'
              : null;
        if (!direction) {
          skipped++;
          errors.push(`Row ${i + 1}: unrecognized direction "${rawDir || '(blank)'}".`);
          continue;
        }

        const rawStatus = (idxStatus >= 0 ? r[idxStatus] ?? '' : '').trim().toUpperCase();
        const executionStatus =
          rawStatus === 'SKIPPED' || rawStatus === 'MISSED' || rawStatus === 'CANCELLED'
            ? rawStatus
            : 'TAKEN';

        const actualEntry = idxEntry >= 0 ? parseNum(r[idxEntry]) : null;
        const actualExit = idxExit >= 0 ? parseNum(r[idxExit]) : null;
        const plannedStop = idxStop >= 0 ? parseNum(r[idxStop]) : null;
        const quantity = Math.max(0.01, (idxQty >= 0 ? parseNum(r[idxQty]) : null) ?? 1);
        const feesUsd = Math.max(0, (idxFees >= 0 ? parseNum(r[idxFees]) : null) ?? 0);
        const setupType = idxSetup >= 0 ? (r[idxSetup] ?? '').trim().slice(0, 100) || null : null;
        const sessionLabel = idxSession >= 0 ? (r[idxSession] ?? '').trim().slice(0, 60) || null : null;
        const notes = idxNotes >= 0 ? (r[idxNotes] ?? '').trim().slice(0, 3000) : '';
        const rawDate = idxDate >= 0 ? (r[idxDate] ?? '').trim() : '';
        const tradeDate =
          rawDate && !Number.isNaN(Date.parse(rawDate))
            ? new Date(rawDate).toISOString()
            : new Date().toISOString();

        const pointValue = instMap.get(instrumentId) ?? null;
        let resultR: number | null = null;
        let resultUsd: number | null = null;
        if (executionStatus === 'TAKEN' && actualEntry !== null) {
          const calc = computeTradeResult({
            direction,
            actualEntry,
            plannedStopLoss: plannedStop,
            actualExit,
            feesUsd,
            quantity,
            pointValue,
          });
          resultR = calc.resultR;
          resultUsd = calc.resultUsd;
        }

        await db.query(
          `INSERT INTO public.journal_trades
           (instrument_id, direction, setup_type, session_label, execution_status,
            actual_entry, actual_exit, planned_stop_loss, fees_usd, result_r, result_usd, quantity, trade_date, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            instrumentId,
            direction,
            setupType,
            sessionLabel,
            executionStatus,
            actualEntry,
            actualExit,
            plannedStop,
            feesUsd,
            resultR,
            resultUsd,
            quantity,
            tradeDate,
            notes,
          ]
        );
        imported++;
      }

      res.status(201).json({ imported, skipped, errors: errors.slice(0, 20) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Performance Analytics ---
  app.get('/api/performance', async (req: Request, res: Response) => {
    try {
      const range = typeof req.query.range === 'string' ? req.query.range : 'ALL';
      const fromParam = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
      const toParam = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;

      const db = getPool();
      const params: unknown[] = [];
      const where: string[] = [];

      if (fromParam && !Number.isNaN(Date.parse(fromParam))) {
        params.push(new Date(fromParam).toISOString());
        where.push(`trade_date >= $${params.length}`);
      } else {
        const cutoff = getDateCutoff(range);
        if (cutoff) {
          params.push(cutoff);
          where.push(`trade_date >= $${params.length}`);
        }
      }

      if (toParam && !Number.isNaN(Date.parse(toParam))) {
        const end = new Date(toParam);
        end.setHours(23, 59, 59, 999);
        params.push(end.toISOString());
        where.push(`trade_date <= $${params.length}`);
      }

      const tradesRes = await db.query(
        `SELECT trade_id, instrument_id, setup_type, direction, execution_status,
                result_r::float8, result_usd::float8, trade_date
         FROM public.journal_trades
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY trade_date ASC`,
        params
      );

      const metrics = computePerformanceMetrics(tradesRes.rows as TradeAnalyticsRow[]);

      const evalSummaryRes = await db.query(
        `SELECT outcome, COUNT(*)::int AS count
         FROM public.evaluations
         GROUP BY outcome
         ORDER BY count DESC`
      );

      const decisionSummaryRes = await db.query(
        `SELECT decision, COUNT(*)::int AS count
         FROM public.analysis_outputs
         GROUP BY decision
         ORDER BY count DESC`
      );

      const evalDetailRes = await db.query(
        `SELECT e.dataset_split, e.outcome, e.target_sequence, e.rule_adherence, e.no_trade_quality,
                o.decision
         FROM public.evaluations e
         LEFT JOIN LATERAL (
           SELECT decision FROM public.analysis_outputs
           WHERE analysis_id = e.analysis_id ORDER BY generated_at DESC LIMIT 1
         ) o ON true`
      );

      let validSetupEvaluated = 0;
      let validSetupHits = 0;
      let validSetupStops = 0;
      let noTradeEvaluated = 0;
      let correctNoTradeCount = 0;
      const adherenceMap = new Map<string, number>();
      const sequenceMap = new Map<string, number>();
      const splitMap = new Map<string, { split: string; count: number; hits: number; stops: number }>();

      const isHit = (o: string) => /tp|target|win|hit/i.test(o) && !/stop|loss|sl|miss/i.test(o);
      const isStop = (o: string) => /stop|loss|\bsl\b|inval/i.test(o);
      const isGoodNoTrade = (o: string, q: string | null) =>
        /correct|good|chop|avoid|saved|valid/i.test(`${o} ${q ?? ''}`);

      for (const row of evalDetailRes.rows) {
        const decision = String(row.decision || '');
        const outcome = String(row.outcome || '');
        const split = String(row.dataset_split || 'forward');
        const adh = String(row.rule_adherence || '').trim() || 'Unspecified';
        const seq = String(row.target_sequence || '').trim() || 'Unspecified';

        adherenceMap.set(adh, (adherenceMap.get(adh) ?? 0) + 1);
        sequenceMap.set(seq, (sequenceMap.get(seq) ?? 0) + 1);

        const sp = splitMap.get(split) ?? { split, count: 0, hits: 0, stops: 0 };
        sp.count += 1;
        if (isHit(outcome)) sp.hits += 1;
        if (isStop(outcome)) sp.stops += 1;
        splitMap.set(split, sp);

        if (decision === 'VALID_SETUP') {
          validSetupEvaluated += 1;
          if (isHit(outcome)) validSetupHits += 1;
          if (isStop(outcome)) validSetupStops += 1;
        } else if (decision === 'NO_TRADE' || decision === 'PASS') {
          noTradeEvaluated += 1;
          if (isGoodNoTrade(outcome, row.no_trade_quality)) correctNoTradeCount += 1;
        }
      }

      const evaluationAnalytics = {
        totalEvaluated: evalDetailRes.rowCount ?? 0,
        validSetupEvaluated,
        validSetupHits,
        validSetupStops,
        validSetupHitRatePct:
          validSetupEvaluated > 0
            ? Number(((validSetupHits / validSetupEvaluated) * 100).toFixed(1))
            : null,
        noTradeEvaluated,
        correctNoTradeCount,
        correctNoTradeRatePct:
          noTradeEvaluated > 0
            ? Number(((correctNoTradeCount / noTradeEvaluated) * 100).toFixed(1))
            : null,
        byRuleAdherence: Array.from(adherenceMap.entries())
          .map(([label, count]) => ({ label, count }))
          .sort((a, b) => b.count - a.count),
        byTargetSequence: Array.from(sequenceMap.entries())
          .map(([label, count]) => ({ label, count }))
          .sort((a, b) => b.count - a.count),
        byDatasetSplit: Array.from(splitMap.values()).sort((a, b) => a.split.localeCompare(b.split)),
      };

      res.json({
        metrics,
        evaluationOutcomes: evalSummaryRes.rows,
        analysisDecisions: decisionSummaryRes.rows,
        evaluationAnalytics,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Knowledge Base (Sources, Lessons, Chunks, Ingestion, RAG Assistant) ---
  app.get('/api/knowledge/sources', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        `SELECT s.*,
                (SELECT COUNT(*)::int FROM public.lessons l WHERE l.source_id = s.source_id) AS lesson_count,
                (SELECT COUNT(*)::int FROM public.knowledge_chunks kc
                  JOIN public.lessons l ON l.lesson_id = kc.lesson_id
                  WHERE l.source_id = s.source_id) AS chunk_count
         FROM public.approved_sources s
         ORDER BY s.date_added DESC`
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/knowledge/sources', async (req: Request, res: Response) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(200),
      creator: z.string().trim().min(1).max(120),
      url: optionalUrlSchema,
      source_type: z.string().trim().min(1).max(60).default('video_series'),
      approval_status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
      notes: z.string().trim().max(1500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid source payload.' });
      return;
    }
    try {
      const d = parsed.data;
      const db = getPool();
      const result = await db.query(
        `INSERT INTO public.approved_sources (title, creator, url, source_type, approval_status, notes)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [d.title, d.creator, d.url || null, d.source_type, d.approval_status, d.notes]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.patch('/api/knowledge/sources/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid source ID.' });
      return;
    }
    const schema = z.object({
      title: z.string().trim().min(2).max(200).optional(),
      creator: z.string().trim().min(1).max(120).optional(),
      url: optionalUrlSchema,
      source_type: z.string().trim().min(1).max(60).optional(),
      notes: z.string().trim().max(1500).optional().nullable(),
      approval_status: z.enum(['pending', 'approved', 'rejected']).optional(),
      cascadeChunks: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid source update.' });
      return;
    }
    const d = parsed.data;
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query('SELECT * FROM public.approved_sources WHERE source_id = $1', [id]);
      if (existing.rowCount === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Source not found.' });
        return;
      }
      const ex = existing.rows[0];
      const nextStatus = d.approval_status ?? ex.approval_status;
      const upd = await client.query(
        `UPDATE public.approved_sources
         SET title = $1, creator = $2, url = $3, source_type = $4, notes = $5, approval_status = $6
         WHERE source_id = $7
         RETURNING *`,
        [
          d.title ?? ex.title,
          d.creator ?? ex.creator,
          d.url !== undefined ? d.url || null : ex.url,
          d.source_type ?? ex.source_type,
          d.notes !== undefined ? d.notes ?? '' : ex.notes,
          nextStatus,
          id,
        ]
      );
      if (d.approval_status && d.cascadeChunks) {
        await client.query(
          `UPDATE public.knowledge_chunks kc
           SET approval_status = $1
           FROM public.lessons l
           WHERE kc.lesson_id = l.lesson_id AND l.source_id = $2`,
          [d.approval_status, id]
        );
      }
      await client.query('COMMIT');
      res.json(upd.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      sendError(res, err);
    } finally {
      client.release();
    }
  });

  app.delete('/api/knowledge/sources/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid source ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query(
        'DELETE FROM public.approved_sources WHERE source_id = $1 RETURNING source_id',
        [id]
      );
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Source not found.' });
        return;
      }
      res.json({ deleted: true, source_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.patch('/api/knowledge/lessons/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid lesson ID.' });
      return;
    }
    const schema = z.object({
      title: z.string().trim().min(2).max(200).optional(),
      lesson_url: optionalUrlSchema,
      category: z.string().trim().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid lesson update.' });
      return;
    }
    try {
      const db = getPool();
      const exRes = await db.query('SELECT * FROM public.lessons WHERE lesson_id = $1', [id]);
      if (exRes.rowCount === 0) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      const ex = exRes.rows[0];
      const nextMeta = {
        ...(ex.metadata_json ?? {}),
        ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
      };
      const upd = await db.query(
        `UPDATE public.lessons
         SET title = $1, lesson_url = $2, metadata_json = $3::jsonb
         WHERE lesson_id = $4
         RETURNING *`,
        [
          parsed.data.title ?? ex.title,
          parsed.data.lesson_url !== undefined ? parsed.data.lesson_url || null : ex.lesson_url,
          JSON.stringify(nextMeta),
          id,
        ]
      );
      res.json(upd.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/knowledge/lessons/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid lesson ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query('DELETE FROM public.lessons WHERE lesson_id = $1 RETURNING lesson_id', [id]);
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Lesson not found.' });
        return;
      }
      res.json({ deleted: true, lesson_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/knowledge/lessons/:id/reextract', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid lesson ID.' });
      return;
    }
    try {
      const db = getPool();
      const chunksRes = await db.query(
        'SELECT content FROM public.knowledge_chunks WHERE lesson_id = $1 ORDER BY created_at ASC',
        [id]
      );
      if ((chunksRes.rowCount ?? 0) === 0) {
        res.status(404).json({ error: 'No chunks found for this lesson.' });
        return;
      }
      const combined = chunksRes.rows.map((r) => String(r.content)).join('\n\n');
      const settings = await loadAppSettings();
      const extraction = await extractVerbatimCorePrinciples({
        transcriptText: combined,
        modelOverride: settings.learningModel,
        customPricing: settings.customPricing,
      });
      await db.query(
        `UPDATE public.lessons
         SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || $1::jsonb
         WHERE lesson_id = $2`,
        [
          JSON.stringify({
            core_principles: extraction.principles,
            extraction_method: extraction.method,
          }),
          id,
        ]
      );
      res.json({
        lessonId: id,
        corePrinciples: extraction.principles,
        extractionMethod: extraction.method,
        extractionWarning: extraction.warning,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.patch('/api/knowledge/chunks/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid chunk ID.' });
      return;
    }
    const schema = z.object({
      knowledge_label: z
        .enum(['source_statement', 'structured_interpretation', 'unverified'])
        .optional(),
      approval_status: z.enum(['pending', 'approved', 'rejected']).optional(),
      concept_tags: z.array(z.string().trim().min(1).max(40)).optional(),
      timeframe_tags: z.array(z.string().trim().min(1).max(20)).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chunk update.' });
      return;
    }
    try {
      const db = getPool();
      const exRes = await db.query('SELECT * FROM public.knowledge_chunks WHERE chunk_id = $1', [id]);
      if (exRes.rowCount === 0) {
        res.status(404).json({ error: 'Chunk not found.' });
        return;
      }
      const ex = exRes.rows[0];
      const upd = await db.query(
        `UPDATE public.knowledge_chunks
         SET knowledge_label = $1, approval_status = $2, concept_tags = $3, timeframe_tags = $4
         WHERE chunk_id = $5
         RETURNING chunk_id, lesson_id, knowledge_label, approval_status, concept_tags, timeframe_tags`,
        [
          parsed.data.knowledge_label ?? ex.knowledge_label,
          parsed.data.approval_status ?? ex.approval_status,
          parsed.data.concept_tags ?? ex.concept_tags ?? [],
          parsed.data.timeframe_tags ?? ex.timeframe_tags ?? [],
          id,
        ]
      );
      res.json(upd.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/knowledge/chunks/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid chunk ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query(
        'DELETE FROM public.knowledge_chunks WHERE chunk_id = $1 RETURNING chunk_id',
        [id]
      );
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Chunk not found.' });
        return;
      }
      res.json({ deleted: true, chunk_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/knowledge/lessons', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        `SELECT l.lesson_id, l.source_id, l.title, l.lesson_url, l.playlist, l.transcript_reference,
                l.lesson_date, l.metadata_json, l.created_at,
                s.title AS source_title, s.creator, s.approval_status AS source_approval_status,
                (SELECT COUNT(*)::int FROM public.knowledge_chunks kc WHERE kc.lesson_id = l.lesson_id) AS chunk_count,
                (SELECT COUNT(*)::int FROM public.knowledge_chunks kc WHERE kc.lesson_id = l.lesson_id AND kc.embedding IS NOT NULL) AS embedded_count
         FROM public.lessons l
         JOIN public.approved_sources s ON s.source_id = l.source_id
         ORDER BY l.created_at DESC`
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/knowledge/search', async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const db = getPool();
      if (!q) {
        const recent = await db.query(
          `SELECT kc.chunk_id, kc.lesson_id, kc.content, kc.timestamp_start, kc.timestamp_end,
                  kc.concept_tags, kc.timeframe_tags, kc.knowledge_label, kc.approval_status,
                  (kc.embedding IS NOT NULL) AS is_embedded, kc.created_at,
                  l.title AS lesson_title, l.lesson_url, s.title AS source_title, s.creator
           FROM public.knowledge_chunks kc
           JOIN public.lessons l ON l.lesson_id = kc.lesson_id
           JOIN public.approved_sources s ON s.source_id = l.source_id
           ORDER BY kc.created_at DESC
           LIMIT 50`
        );
        res.json(recent.rows);
        return;
      }

      const result = await db.query(
        `SELECT kc.chunk_id, kc.lesson_id, kc.content, kc.timestamp_start, kc.timestamp_end,
                kc.concept_tags, kc.timeframe_tags, kc.knowledge_label, kc.approval_status,
                (kc.embedding IS NOT NULL) AS is_embedded, kc.created_at,
                l.title AS lesson_title, l.lesson_url, s.title AS source_title, s.creator
         FROM public.knowledge_chunks kc
         JOIN public.lessons l ON l.lesson_id = kc.lesson_id
         JOIN public.approved_sources s ON s.source_id = l.source_id
         WHERE kc.tsv @@ plainto_tsquery('english', $1)
            OR kc.content ILIKE $2
            OR l.title ILIKE $2
         ORDER BY kc.created_at DESC
         LIMIT 50`,
        [q, `%${q}%`]
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/knowledge/ingest', async (req: Request, res: Response) => {
    const schema = z.object({
      sourceId: z.string().uuid(),
      lessonTitle: z.string().trim().min(2).max(200),
      lessonUrl: optionalUrlSchema,
      playlist: z.string().trim().max(120).optional().nullable(),
      transcriptReference: z.string().trim().max(200).optional().nullable(),
      lessonDate: z.string().trim().optional().nullable(),
      category: z.string().trim().max(80).optional().default('Market Structure'),
      content: z.string().trim().min(20).max(200_000),
      conceptTags: z.array(z.string().trim().min(1).max(40)).optional().default([]),
      timeframeTags: z.array(z.string().trim().min(1).max(20)).optional().default([]),
      knowledgeLabel: z
        .enum(['source_statement', 'structured_interpretation', 'unverified'])
        .default('source_statement'),
      timestampStart: z.string().trim().max(30).optional().nullable(),
      timestampEnd: z.string().trim().max(30).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid ingestion payload.' });
      return;
    }
    try {
      const settings = await loadAppSettings();
      const result = await ingestKnowledgeDocument({
        ...parsed.data,
        lessonDate:
          parsed.data.lessonDate && !Number.isNaN(Date.parse(parsed.data.lessonDate))
            ? parsed.data.lessonDate.slice(0, 10)
            : null,
        customPricing: settings.customPricing,
      });
      res.status(201).json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/knowledge/embed-pending', async (_req: Request, res: Response) => {
    try {
      const settings = await loadAppSettings();
      const result = await embedPendingChunks(25, settings.customPricing);
      res.json(result);
    } catch (err) {
      sendError(res, err, isGeminiConfigured() ? 500 : 503);
    }
  });

  app.post('/api/knowledge/ask', async (req: Request, res: Response) => {
    const schema = z.object({
      question: z.string().trim().min(3).max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid ICT question (at least 3 characters).' });
      return;
    }
    if (!isGeminiConfigured()) {
      sendError(res, new GeminiNotConfiguredError());
      return;
    }
    try {
      const settings = await loadAppSettings();
      const rag = await retrieveRelevantChunks(parsed.data.question, 6, settings.customPricing);
      const answer = await answerIctLearningQuestion({
        question: parsed.data.question,
        ragChunks: rag.chunks,
        modelOverride: settings.learningModel,
        customPricing: settings.customPricing,
      });
      res.json({
        ...answer,
        retrievalMode: rag.mode,
        retrievedChunks: rag.chunks,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Upload raw transcript file (.txt, .md, .srt, .vtt, .csv) onto a Source Approval Registry entry
  // and extract core principles verbatim (exact wording preserved, zero paraphrasing).
  app.post('/api/knowledge/upload-transcript', async (req: Request, res: Response) => {
    const schema = z.object({
      sourceId: z.string().uuid(),
      fileName: z.string().trim().min(1).max(200),
      content: z.string().trim().min(20).max(500_000),
      lessonTitle: z.string().trim().max(200).optional(),
      category: z.string().trim().max(80).optional().default('Transcript'),
      extractCorePrinciples: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid transcript upload.' });
      return;
    }
    try {
      const settings = await loadAppSettings();
      const normalizedText = normalizeTranscriptText(parsed.data.content, parsed.data.fileName);
      if (normalizedText.length < 20) {
        res.status(400).json({ error: 'Uploaded transcript did not contain enough readable text.' });
        return;
      }

      const defaultTitle = parsed.data.fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      const lessonTitle = parsed.data.lessonTitle?.trim() || defaultTitle || 'Uploaded Transcript';

      const ingestRes = await ingestKnowledgeDocument({
        sourceId: parsed.data.sourceId,
        lessonTitle,
        transcriptReference: parsed.data.fileName,
        category: parsed.data.category,
        content: normalizedText,
        conceptTags: [],
        timeframeTags: [],
        knowledgeLabel: 'source_statement',
        customPricing: settings.customPricing,
      });

      let extraction: Awaited<ReturnType<typeof extractVerbatimCorePrinciples>> = {
        principles: [],
        method: 'deterministic_verbatim',
        warning: null,
      };
      if (parsed.data.extractCorePrinciples) {
        extraction = await extractVerbatimCorePrinciples({
          transcriptText: normalizedText,
          modelOverride: settings.learningModel,
          customPricing: settings.customPricing,
        });
      }

      // Persist extracted verbatim principles into lessons.metadata_json without altering raw chunks
      const db = getPool();
      await db.query(
        `UPDATE public.lessons
         SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || $1::jsonb
         WHERE lesson_id = $2`,
        [
          JSON.stringify({
            category: parsed.data.category,
            file_name: parsed.data.fileName,
            core_principles: extraction.principles,
            extraction_method: extraction.method,
          }),
          ingestRes.lessonId,
        ]
      );

      res.status(201).json({
        ...ingestRes,
        lessonTitle,
        fileName: parsed.data.fileName,
        corePrinciples: extraction.principles,
        extractionMethod: extraction.method,
        extractionWarning: extraction.warning,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Persistent Assistant Threads & Confirmations ---
  app.get('/api/assistant/threads', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(
        `SELECT t.thread_id, t.title, t.created_at, t.updated_at,
                (SELECT COUNT(*)::int FROM public.assistant_messages m WHERE m.thread_id = t.thread_id) AS message_count
         FROM public.assistant_threads t
         ORDER BY t.updated_at DESC
         LIMIT 50`
      );
      res.json(result.rows);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/assistant/threads', async (req: Request, res: Response) => {
    const schema = z.object({
      title: z.string().trim().min(1).max(120).optional().default('New Conversation'),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid thread title.' });
      return;
    }
    try {
      const db = getPool();
      const result = await db.query(
        'INSERT INTO public.assistant_threads (title) VALUES ($1) RETURNING *',
        [parsed.data.title]
      );
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/assistant/threads/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid thread ID.' });
      return;
    }
    try {
      const db = getPool();
      const threadRes = await db.query('SELECT * FROM public.assistant_threads WHERE thread_id = $1', [id]);
      if (threadRes.rowCount === 0) {
        res.status(404).json({ error: 'Thread not found.' });
        return;
      }
      const msgsRes = await db.query(
        'SELECT * FROM public.assistant_messages WHERE thread_id = $1 ORDER BY created_at ASC',
        [id]
      );
      res.json({ thread: threadRes.rows[0], messages: msgsRes.rows });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/assistant/threads/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid thread ID.' });
      return;
    }
    try {
      const db = getPool();
      const del = await db.query(
        'DELETE FROM public.assistant_threads WHERE thread_id = $1 RETURNING thread_id',
        [id]
      );
      if (del.rowCount === 0) {
        res.status(404).json({ error: 'Thread not found.' });
        return;
      }
      res.json({ deleted: true, thread_id: id });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/assistant/confirm-action', async (req: Request, res: Response) => {
    const schema = z.object({
      threadId: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(80),
      args: z.record(z.string(), z.unknown()).default({}),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid confirmation payload.' });
      return;
    }
    try {
      const settings = await loadAppSettings();
      const outcome = await runConfirmedSiteAction({
        name: parsed.data.name,
        args: parsed.data.args,
        customPricing: settings.customPricing,
      });
      if (parsed.data.threadId) {
        const db = getPool();
        await db.query(
          `INSERT INTO public.assistant_messages (thread_id, role, content, actions_json)
           VALUES ($1, 'assistant', $2, $3::jsonb)`,
          [
            parsed.data.threadId,
            outcome.action.ok
              ? `Confirmed and executed: ${outcome.action.summary}`
              : `Action failed: ${outcome.action.summary}`,
            JSON.stringify([outcome.action]),
          ]
        );
        await db.query(
          'UPDATE public.assistant_threads SET updated_at = now() WHERE thread_id = $1',
          [parsed.data.threadId]
        );
      }
      res.json(outcome);
    } catch (err) {
      sendError(res, err);
    }
  });

  // Action-executing Gemini right-sidebar site assistant (function calling + attachments + history)
  app.post('/api/assistant/chat', async (req: Request, res: Response) => {
    const schema = z.object({
      threadId: z.string().uuid().optional(),
      messages: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant']),
            text: z.string().trim().min(1).max(10_000),
          })
        )
        .min(1)
        .max(24),
      activeRoute: z.string().trim().max(60).optional().default('dashboard'),
      confirmWriteActions: z.boolean().optional().default(false),
      attachments: z
        .array(
          z.object({
            kind: z.enum(['image', 'text']),
            fileName: z.string().trim().min(1).max(200),
            mimeType: z.string().trim().min(1).max(100),
            data: z.string().min(1).max(6_000_000),
          })
        )
        .max(4)
        .optional()
        .default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat request.' });
      return;
    }
    if (!isGeminiConfigured()) {
      sendError(res, new GeminiNotConfiguredError());
      return;
    }

    // Validate attachments strictly
    const validatedAttachments: AssistantAttachment[] = [];
    for (const att of parsed.data.attachments) {
      if (att.kind === 'image') {
        const cleanMime = att.mimeType === 'image/jpg' ? 'image/jpeg' : att.mimeType;
        if (cleanMime !== 'image/png' && cleanMime !== 'image/jpeg' && cleanMime !== 'image/webp') {
          res.status(400).json({ error: `Unsupported image type "${att.mimeType}". Use PNG, JPEG, or WebP.` });
          return;
        }
        const rawBase64 = att.data.replace(/^data:image\/[^;]+;base64,/, '');
        if (rawBase64.length > 5_600_000) {
          res.status(400).json({ error: `Image "${att.fileName}" exceeds the 4 MB attachment limit.` });
          return;
        }
        validatedAttachments.push({
          kind: 'image',
          fileName: att.fileName,
          mimeType: cleanMime,
          data: rawBase64,
        });
      } else {
        if (att.data.length > 120_000) {
          res.status(400).json({ error: `File "${att.fileName}" exceeds the 120,000 character limit.` });
          return;
        }
        validatedAttachments.push({
          kind: 'text',
          fileName: att.fileName,
          mimeType: att.mimeType,
          data: att.data,
        });
      }
    }

    try {
      const db = getPool();
      const settings = await loadAppSettings();
      const lastUserText = parsed.data.messages[parsed.data.messages.length - 1]?.text || 'Conversation';

      let threadId = parsed.data.threadId;
      if (!threadId) {
        const title = lastUserText.replace(/\s+/g, ' ').slice(0, 60) || 'New Conversation';
        const created = await db.query(
          'INSERT INTO public.assistant_threads (title) VALUES ($1) RETURNING thread_id',
          [title]
        );
        threadId = created.rows[0].thread_id as string;
      }

      const attachmentMeta = validatedAttachments.map((a) => ({
        fileName: a.fileName,
        kind: a.kind,
        mimeType: a.mimeType,
      }));

      await db.query(
        `INSERT INTO public.assistant_messages (thread_id, role, content, attachment_meta_json)
         VALUES ($1, 'user', $2, $3::jsonb)`,
        [threadId, lastUserText, JSON.stringify(attachmentMeta)]
      );

      const result = await runSiteAssistantChat({
        messages: parsed.data.messages,
        activeRoute: parsed.data.activeRoute,
        attachments: validatedAttachments,
        confirmWriteActions: parsed.data.confirmWriteActions,
        modelOverride: settings.learningModel,
        customPricing: settings.customPricing,
      });

      await db.query(
        `INSERT INTO public.assistant_messages (thread_id, role, content, actions_json)
         VALUES ($1, 'assistant', $2, $3::jsonb)`,
        [threadId, result.reply, JSON.stringify(result.actions)]
      );
      await db.query(
        'UPDATE public.assistant_threads SET updated_at = now() WHERE thread_id = $1',
        [threadId]
      );

      res.json({ ...result, threadId });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/knowledge/summary', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const result = await db.query(`
        SELECT
          (SELECT COUNT(*)::int FROM public.approved_sources WHERE approval_status = 'approved') AS approved_sources,
          (SELECT COUNT(*)::int FROM public.approved_sources WHERE approval_status = 'pending') AS pending_sources,
          (SELECT COUNT(*)::int FROM public.approved_sources WHERE approval_status = 'rejected') AS rejected_sources,
          (SELECT COUNT(*)::int FROM public.lessons) AS total_lessons,
          (SELECT COUNT(*)::int FROM public.knowledge_chunks) AS total_chunks,
          (SELECT COUNT(*)::int FROM public.knowledge_chunks WHERE approval_status = 'approved') AS approved_chunks,
          (SELECT COUNT(*)::int FROM public.knowledge_chunks WHERE embedding IS NOT NULL) AS embedded_chunks
      `);
      res.json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Economic Events (Forex Factory auto-sync + manual entries) ---
  app.get('/api/economic-events', async (req: Request, res: Response) => {
    try {
      const db = getPool();
      const impact = typeof req.query.impact === 'string' && ['HIGH', 'MEDIUM', 'LOW'].includes(req.query.impact)
        ? req.query.impact
        : null;
      const currency = typeof req.query.currency === 'string' && req.query.currency.trim() && req.query.currency !== 'ALL'
        ? req.query.currency.trim().toUpperCase()
        : null;

      const params: unknown[] = [];
      const where: string[] = [];
      if (impact) {
        params.push(impact);
        where.push(`impact = $${params.length}`);
      }
      if (currency) {
        params.push(currency);
        where.push(`currency = $${params.length}`);
      }

      const result = await db.query(
        `SELECT * FROM public.economic_events
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY event_time_utc ASC
         LIMIT 200`,
        params
      );
      const syncInfo = getForexFactorySyncState();
      res.json({
        forexFactoryConfigured: true,
        forexFactorySync: syncInfo,
        myfxbookConfigured: false,
        statusMessage: syncInfo.lastSyncedAt
          ? `Auto-synced from Forex Factory (${syncInfo.lastTotalFetched} weekly events). Last updated ${new Date(syncInfo.lastSyncedAt).toUTCString()}.`
          : syncInfo.lastError
            ? `Forex Factory sync issue: ${syncInfo.lastError}. You can retry sync or add events manually.`
            : 'Forex Factory automatic news feed is active and syncs every 4 hours. You can also add custom events manually.',
        events: result.rows,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/economic-events/sync-forexfactory', async (_req: Request, res: Response) => {
    try {
      const outcome = await syncForexFactoryNews();
      res.status(outcome.ok ? 200 : 502).json(outcome);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/economic-events', async (req: Request, res: Response) => {
    const schema = z.object({
      event_time_utc: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid event timestamp'),
      currency: z.string().trim().min(2).max(10).toUpperCase(),
      title: z.string().trim().min(2).max(160),
      impact: z.enum(['LOW', 'MEDIUM', 'HIGH']),
      actual_value: z.string().trim().max(40).optional().nullable(),
      forecast_value: z.string().trim().max(40).optional().nullable(),
      previous_value: z.string().trim().max(40).optional().nullable(),
      notes: z.string().trim().max(500).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid economic event.' });
      return;
    }
    try {
      const d = parsed.data;
      const db = getPool();
      const result = await db.query(
        `INSERT INTO public.economic_events
         (event_time_utc, currency, title, impact, source, actual_value, forecast_value, previous_value, notes)
         VALUES ($1,$2,$3,$4,'manual_entry',$5,$6,$7,$8)
         RETURNING *`,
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
      res.status(201).json(result.rows[0]);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/economic-events/:id', async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Invalid event ID.' });
      return;
    }
    try {
      const db = getPool();
      await db.query('DELETE FROM public.economic_events WHERE event_id = $1', [id]);
      res.json({ deleted: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Settings (no secrets persisted in DB) ---
  app.get('/api/settings', async (_req: Request, res: Response) => {
    try {
      const settings = await loadAppSettings();
      const dbStatus = isDatabaseConfigured()
        ? await testDatabaseConnection()
        : { connected: false, hasVector: false };
      res.json({
        settings,
        integrations: {
          geminiConfigured: isGeminiConfigured(),
          embeddingModel: AI_CONFIG.embeddingModel,
          promptVersion: AI_CONFIG.promptVersion,
          ruleVersion: AI_CONFIG.ruleVersion,
          databaseConnected: dbStatus.connected,
          pgvectorEnabled: dbStatus.hasVector,
          forexFactoryConfigured: true,
          forexFactoryLastSync: getForexFactorySyncState().lastSyncedAt,
          myfxbookConfigured: false,
          githubConfigured: Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_REPO_URL),
        },
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/settings', async (req: Request, res: Response) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings payload.' });
      return;
    }
    try {
      const current = await loadAppSettings();
      const merged: AppSettingsRecord = {
        ...current,
        ...parsed.data,
        customPricing: parsed.data.customPricing
          ? { ...current.customPricing, ...parsed.data.customPricing }
          : current.customPricing,
      };
      const db = getPool();
      await db.query(
        `INSERT INTO public.app_settings (settings_key, value_json, updated_at)
         VALUES ('global', $1::jsonb, now())
         ON CONFLICT (settings_key)
         DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = now()`,
        [JSON.stringify(merged)]
      );
      res.json({ settings: merged });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- AI API Usage & Estimated Cost Dashboard ---
  app.get('/api/usage', async (_req: Request, res: Response) => {
    try {
      const db = getPool();
      const settings = await loadAppSettings();

      const monthStart = new Date();
      monthStart.setDate(1);
      monthStart.setHours(0, 0, 0, 0);

      const [totalsRes, monthRes, byModelRes, logsRes] = await Promise.all([
        db.query(`
          SELECT
            COUNT(*)::int AS total_requests,
            COALESCE(SUM(tokens_in), 0)::bigint AS tokens_in,
            COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out,
            COALESCE(SUM(total_tokens), 0)::bigint AS total_tokens,
            COALESCE(SUM(estimated_cost_usd), 0)::float8 AS estimated_cost_usd,
            COUNT(*) FILTER (WHERE status = 'error')::int AS error_count
          FROM public.ai_usage_logs
        `),
        db.query(
          `SELECT
            COUNT(*)::int AS month_requests,
            COALESCE(SUM(total_tokens), 0)::bigint AS month_tokens,
            COALESCE(SUM(estimated_cost_usd), 0)::float8 AS month_cost_usd
           FROM public.ai_usage_logs
           WHERE created_at >= $1`,
          [monthStart.toISOString()]
        ),
        db.query(`
          SELECT model_id,
                 COUNT(*)::int AS requests,
                 COALESCE(SUM(tokens_in), 0)::bigint AS tokens_in,
                 COALESCE(SUM(tokens_out), 0)::bigint AS tokens_out,
                 COALESCE(SUM(estimated_cost_usd), 0)::float8 AS estimated_cost_usd
          FROM public.ai_usage_logs
          GROUP BY model_id
          ORDER BY estimated_cost_usd DESC
        `),
        db.query(`
          SELECT usage_id, request_type, model_id, provider, tokens_in, tokens_out,
                 total_tokens, estimated_cost_usd::float8, latency_ms, status, error_message, created_at
          FROM public.ai_usage_logs
          ORDER BY created_at DESC
          LIMIT 50
        `),
      ]);

      const totals = totalsRes.rows[0];
      const month = monthRes.rows[0];
      const budgetPct =
        settings.monthlyBudgetUsd > 0
          ? Number(((Number(month.month_cost_usd) / settings.monthlyBudgetUsd) * 100).toFixed(1))
          : 0;

      res.json({
        totals: {
          ...totals,
          tokens_in: Number(totals.tokens_in),
          tokens_out: Number(totals.tokens_out),
          total_tokens: Number(totals.total_tokens),
        },
        month: {
          ...month,
          month_tokens: Number(month.month_tokens),
          budgetUsd: settings.monthlyBudgetUsd,
          warningThresholdPct: settings.budgetWarningPct,
          budgetUsedPct: budgetPct,
          warningTriggered: budgetPct >= settings.budgetWarningPct && settings.monthlyBudgetUsd > 0,
        },
        byModel: byModelRes.rows.map((r) => ({
          ...r,
          tokens_in: Number(r.tokens_in),
          tokens_out: Number(r.tokens_out),
        })),
        logs: logsRes.rows,
        pricingNote:
          'Costs are calculated estimates from configurable per-million-token pricing and may differ from final provider billing.',
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Return JSON 404 for unknown API routes
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global error handler for unexpected JSON/body errors
  app.use((err: Error, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(400).json({ error: err.message || 'Bad request.' });
  });

  // Vite middleware in dev / static dist serving in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build not found. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`ICT Trading Intelligence server listening on http://localhost:${port}`);
    if (isDatabaseConfigured()) {
      startForexFactoryAutoSync();
    }
  });
}

startServer();
