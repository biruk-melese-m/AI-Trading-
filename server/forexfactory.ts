import { z } from 'zod';
import { getPool } from './db.ts';

const FOREX_FACTORY_FEED_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';

const rawFfEventSchema = z.object({
  title: z.string().trim().min(1).max(240),
  country: z.string().trim().min(1).max(16),
  date: z.string().trim().min(1),
  impact: z.string().trim().optional().default('Low'),
  forecast: z.string().trim().optional().default(''),
  previous: z.string().trim().optional().default(''),
  actual: z.string().trim().optional().default(''),
});

export interface ForexFactorySyncState {
  lastSyncedAt: string | null;
  lastError: string | null;
  lastInserted: number;
  lastUpdated: number;
  lastTotalFetched: number;
}

const syncState: ForexFactorySyncState = {
  lastSyncedAt: null,
  lastError: null,
  lastInserted: 0,
  lastUpdated: 0,
  lastTotalFetched: 0,
};

let activeSyncPromise: Promise<ForexFactorySyncResult> | null = null;

export interface ForexFactorySyncResult {
  ok: boolean;
  source: 'forexfactory';
  fetched: number;
  inserted: number;
  updated: number;
  syncedAt: string;
  cached?: boolean;
  error?: string;
}

const MIN_SYNC_INTERVAL_MS = 5 * 60 * 1000;

export function getForexFactorySyncState(): ForexFactorySyncState {
  return { ...syncState };
}

function normalizeImpact(raw: string): {
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  note: string | null;
} {
  const lower = raw.trim().toLowerCase();
  if (lower === 'high') return { impact: 'HIGH', note: null };
  if (lower === 'medium') return { impact: 'MEDIUM', note: null };
  if (lower === 'holiday') return { impact: 'LOW', note: 'Bank Holiday' };
  return { impact: 'LOW', note: null };
}

/**
 * Fetches this week's public Forex Factory economic calendar JSON and upserts
 * events cleanly into public.economic_events without creating duplicates.
 * Enforces a 5-minute cooldown to respect Forex Factory CDN rate limits (HTTP 429).
 */
export async function syncForexFactoryNews(): Promise<ForexFactorySyncResult> {
  if (activeSyncPromise) return activeSyncPromise;

  if (syncState.lastSyncedAt) {
    const elapsedMs = Date.now() - Date.parse(syncState.lastSyncedAt);
    if (!Number.isNaN(elapsedMs) && elapsedMs < MIN_SYNC_INTERVAL_MS) {
      return {
        ok: true,
        source: 'forexfactory',
        fetched: syncState.lastTotalFetched,
        inserted: 0,
        updated: 0,
        syncedAt: syncState.lastSyncedAt,
        cached: true,
      };
    }
  }

  activeSyncPromise = (async () => {
    const nowIso = new Date().toISOString();
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12_000);
      let response: globalThis.Response;
      try {
        response = await fetch(FOREX_FACTORY_FEED_URL, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'ICT-Trading-Intelligence/1.0',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        throw new Error(`Forex Factory feed returned HTTP ${response.status}.`);
      }

      const rawJson = (await response.json()) as unknown;
      if (!Array.isArray(rawJson)) {
        throw new Error('Forex Factory feed returned an unexpected payload format.');
      }

      const db = getPool();
      let inserted = 0;
      let updated = 0;
      let validCount = 0;

      const client = await db.connect();
      try {
        await client.query('BEGIN');

        for (const item of rawJson) {
          const parsed = rawFfEventSchema.safeParse(item);
          if (!parsed.success) continue;
          const ev = parsed.data;
          const parsedDate = Date.parse(ev.date);
          if (Number.isNaN(parsedDate)) continue;

          validCount += 1;
          const eventTimeIso = new Date(parsedDate).toISOString();
          const currency = ev.country.toUpperCase().slice(0, 10);
          const { impact, note } = normalizeImpact(ev.impact);
          const forecastVal = ev.forecast || null;
          const previousVal = ev.previous || null;
          const actualVal = ev.actual || null;

          const existing = await client.query(
            `SELECT event_id FROM public.economic_events
             WHERE source = 'forexfactory'
               AND event_time_utc = $1
               AND currency = $2
               AND title = $3
             LIMIT 1`,
            [eventTimeIso, currency, ev.title]
          );

          if ((existing.rowCount ?? 0) > 0) {
            await client.query(
              `UPDATE public.economic_events
               SET impact = $1,
                   forecast_value = COALESCE($2, forecast_value),
                   previous_value = COALESCE($3, previous_value),
                   actual_value = COALESCE($4, actual_value),
                   notes = COALESCE($5, notes),
                   retrieved_at_utc = $6
               WHERE event_id = $7`,
              [impact, forecastVal, previousVal, actualVal, note, nowIso, existing.rows[0].event_id]
            );
            updated += 1;
          } else {
            await client.query(
              `INSERT INTO public.economic_events
               (event_time_utc, currency, title, impact, source, actual_value, forecast_value, previous_value, notes, retrieved_at_utc)
               VALUES ($1,$2,$3,$4,'forexfactory',$5,$6,$7,$8,$9)`,
              [eventTimeIso, currency, ev.title, impact, actualVal, forecastVal, previousVal, note, nowIso]
            );
            inserted += 1;
          }
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }

      syncState.lastSyncedAt = nowIso;
      syncState.lastError = null;
      syncState.lastInserted = inserted;
      syncState.lastUpdated = updated;
      syncState.lastTotalFetched = validCount;

      return {
        ok: true,
        source: 'forexfactory',
        fetched: validCount,
        inserted,
        updated,
        syncedAt: nowIso,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to sync Forex Factory calendar.';
      syncState.lastError = message;
      return {
        ok: false,
        source: 'forexfactory',
        fetched: 0,
        inserted: 0,
        updated: 0,
        syncedAt: nowIso,
        error: message,
      };
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

/**
 * Starts an automatic background sync on startup and every 4 hours.
 */
export function startForexFactoryAutoSync(): void {
  const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
  // Delay slightly after boot so DB init finishes cleanly first
  setTimeout(() => {
    void (async () => {
      try {
        const db = getPool();
        const stats = await db.query(
          `SELECT COUNT(*)::int AS cnt, MAX(retrieved_at_utc) AS last_at
           FROM public.economic_events
           WHERE source = 'forexfactory'`
        );
        const row = stats.rows[0];
        if (row && row.last_at) {
          syncState.lastSyncedAt = new Date(row.last_at).toISOString();
          syncState.lastTotalFetched = Number(row.cnt ?? 0);
        }
      } catch {
        // non-fatal; proceed to live sync attempt
      }
      const res = await syncForexFactoryNews();
      if (res.ok) {
        if (res.cached) {
          console.log(
            `Forex Factory news already fresh in PostgreSQL (${res.fetched} events, synced ${res.syncedAt}).`
          );
        } else {
          console.log(
            `Forex Factory news auto-synced: ${res.fetched} events (${res.inserted} new, ${res.updated} updated).`
          );
        }
      } else {
        console.warn(`Forex Factory auto-sync warning: ${res.error}`);
      }
    })();
  }, 1500);

  const timer = setInterval(() => {
    void syncForexFactoryNews();
  }, FOUR_HOURS_MS);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}
