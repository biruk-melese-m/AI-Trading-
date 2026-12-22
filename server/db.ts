import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

let pool: pg.Pool | null = null;
let schemaInitialized = false;

export function getPool(): pg.Pool {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not configured in the server environment.');
  }
  if (!pool) {
    const conn = process.env.DATABASE_URL;
    const isLocal = conn.includes('localhost') || conn.includes('127.0.0.1');
    pool = new Pool({
      connectionString: conn,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
  }
  return pool;
}

export async function ensureSchemaExtensions(): Promise<void> {
  if (schemaInitialized) return;
  const db = getPool();
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Settings persistence (no secrets stored here)
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.app_settings (
        settings_key text PRIMARY KEY,
        value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);

    // AI API usage & estimated cost tracking
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.ai_usage_logs (
        usage_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        request_type text NOT NULL,
        model_id text NOT NULL,
        provider text NOT NULL DEFAULT 'google-gemini',
        tokens_in integer NOT NULL DEFAULT 0,
        tokens_out integer NOT NULL DEFAULT 0,
        total_tokens integer NOT NULL DEFAULT 0,
        estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
        latency_ms integer,
        status text NOT NULL DEFAULT 'success',
        error_message text,
        related_id uuid,
        created_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);

    // Support standalone manual journal entries alongside plan-linked entries
    // without modifying or deleting any existing columns or foreign keys.
    await client.query(`
      ALTER TABLE public.journal_trades
      ALTER COLUMN plan_id DROP NOT NULL;
    `);
    await client.query(`
      ALTER TABLE public.journal_trades
      ADD COLUMN IF NOT EXISTS instrument_id text REFERENCES public.instruments(instrument_id),
      ADD COLUMN IF NOT EXISTS direction text CHECK (direction IS NULL OR direction IN ('LONG', 'SHORT')),
      ADD COLUMN IF NOT EXISTS setup_type text,
      ADD COLUMN IF NOT EXISTS session_label text,
      ADD COLUMN IF NOT EXISTS planned_stop_loss numeric,
      ADD COLUMN IF NOT EXISTS trade_date timestamp with time zone NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS result_usd numeric,
      ADD COLUMN IF NOT EXISTS quantity numeric NOT NULL DEFAULT 1;
    `);

    // Add optional actual/forecast/previous columns to economic_events for manual or imported events
    await client.query(`
      ALTER TABLE public.economic_events
      ADD COLUMN IF NOT EXISTS actual_value text,
      ADD COLUMN IF NOT EXISTS forecast_value text,
      ADD COLUMN IF NOT EXISTS previous_value text,
      ADD COLUMN IF NOT EXISTS notes text;
    `);

    // #2 Persist uploaded chart screenshots safely inside PostgreSQL for Analysis History preview
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.chart_image_blobs (
        chart_id uuid PRIMARY KEY REFERENCES public.chart_inputs(chart_id) ON DELETE CASCADE,
        mime_type text NOT NULL,
        image_base64 text NOT NULL,
        byte_size integer NOT NULL,
        created_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);

    // #3 Persistent right-sidebar assistant chat threads & messages
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.assistant_threads (
        thread_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text NOT NULL DEFAULT 'New Conversation',
        created_at timestamp with time zone NOT NULL DEFAULT now(),
        updated_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.assistant_messages (
        message_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        thread_id uuid NOT NULL REFERENCES public.assistant_threads(thread_id) ON DELETE CASCADE,
        role text NOT NULL CHECK (role IN ('user', 'assistant')),
        content text NOT NULL,
        actions_json jsonb,
        attachment_meta_json jsonb,
        created_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);

    // #10 Saved Analysis Templates (instrument, contract, session, feed presets)
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.analysis_templates (
        template_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        instrument_id text NOT NULL REFERENCES public.instruments(instrument_id),
        contract text,
        price_feed text,
        session_label text,
        timezone text NOT NULL DEFAULT 'America/New_York',
        default_notes text,
        created_at timestamp with time zone NOT NULL DEFAULT now()
      );
    `);

    await client.query('COMMIT');
    schemaInitialized = true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function testDatabaseConnection(): Promise<{
  connected: boolean;
  hasVector: boolean;
  error?: string;
}> {
  try {
    const db = getPool();
    await db.query('SELECT 1');
    const vec = await db.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'vector' LIMIT 1"
    );
    return { connected: true, hasVector: vec.rowCount !== null && vec.rowCount > 0 };
  } catch (err) {
    return {
      connected: false,
      hasVector: false,
      error: err instanceof Error ? err.message : 'Database connection error',
    };
  }
}
