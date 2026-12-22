import { useEffect, useState, useCallback } from 'react';
import { Save, CheckCircle2, AlertCircle, Database, Server, KeyRound, Calendar, Activity, Loader2 } from 'lucide-react';
import { apiFetch, formatUtcDateTime } from '../lib/api';
import type {
  AiHealthCheckResult,
  AppSettingsRecord,
  Instrument,
  KnowledgeSummary,
  SettingsResponse,
  UsageResponse,
} from '../types';

interface SettingsPageProps {
  instruments: Instrument[];
  theme: 'light' | 'dark';
  onSetTheme: (t: 'light' | 'dark') => void;
  onSettingsUpdated: () => void;
}

export function SettingsPage({
  instruments,
  theme,
  onSetTheme,
  onSettingsUpdated,
}: SettingsPageProps) {
  const [settings, setSettings] = useState<AppSettingsRecord | null>(null);
  const [integrations, setIntegrations] = useState<SettingsResponse['integrations'] | null>(null);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [kbSummary, setKbSummary] = useState<KnowledgeSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testingHealth, setTestingHealth] = useState(false);
  const [healthResult, setHealthResult] = useState<AiHealthCheckResult | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [settRes, usageRes, kbRes] = await Promise.all([
        apiFetch<SettingsResponse>('/api/settings'),
        apiFetch<UsageResponse>('/api/usage'),
        apiFetch<KnowledgeSummary>('/api/knowledge/summary'),
      ]);
      setSettings(settRes.settings);
      setIntegrations(settRes.integrations);
      setUsage(usageRes);
      setKbSummary(kbRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          workspaceName: settings.workspaceName,
          defaultInstrument: settings.defaultInstrument,
          defaultTimezone: settings.defaultTimezone,
          analysisModel: settings.analysisModel,
          learningModel: settings.learningModel,
          monthlyBudgetUsd: Number(settings.monthlyBudgetUsd) || 0,
          budgetWarningPct: Number(settings.budgetWarningPct) || 80,
          customPricing: settings.customPricing,
        }),
      });
      setNotice('Settings saved to PostgreSQL.');
      onSettingsUpdated();
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestGemini = async () => {
    setTestingHealth(true);
    setHealthResult(null);
    try {
      const res = await fetch('/api/ai/health-check');
      const json = (await res.json()) as AiHealthCheckResult;
      setHealthResult(json);
      void loadAll();
    } catch (err) {
      setHealthResult({
        ok: false,
        model: settings?.analysisModel || 'unknown',
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Unable to reach health check endpoint.',
      });
    } finally {
      setTestingHealth(false);
    }
  };

  const updateModelPricing = (
    modelId: string,
    field: 'inputPerMillionUsd' | 'outputPerMillionUsd',
    value: number
  ) => {
    if (!settings) return;
    const prev = settings.customPricing?.[modelId] ?? {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    };
    setSettings({
      ...settings,
      customPricing: {
        ...settings.customPricing,
        [modelId]: {
          ...prev,
          [field]: Number.isFinite(value) && value >= 0 ? value : 0,
        },
      },
    });
  };

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      <div>
        <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
          Settings &amp; Usage Control
        </h2>
        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
          Workspace preferences, live integration status, AI model selection, and API usage tracking. Credentials remain strictly server-side.
        </p>
      </div>

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bullish dark:border-dark-bullish bg-light-bullish-container dark:bg-dark-bullish-container text-light-on-bullish-container dark:text-dark-on-bullish-container font-body text-body-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          <span>{notice}</span>
        </div>
      )}

      {/* Integration Status Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-1">
          <div className="flex items-center gap-2 font-label text-label-sm">
            <Database className="w-4 h-4" /> Supabase Postgres
          </div>
          <div className="font-mono text-mono-md">
            {integrations?.databaseConnected ? 'Connected' : 'Disconnected'}
          </div>
          <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            pgvector: {integrations?.pgvectorEnabled ? 'Enabled (1536d)' : 'Unavailable'}
          </div>
        </div>

        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-1">
          <div className="flex items-center gap-2 font-label text-label-sm">
            <KeyRound className="w-4 h-4" /> Gemini API Key
          </div>
          <div
            className={`font-mono text-mono-md ${
              integrations?.geminiConfigured
                ? 'text-light-bullish dark:text-dark-bullish'
                : 'text-light-warning dark:text-dark-warning'
            }`}
          >
            {integrations?.geminiConfigured ? 'Configured' : 'Not Configured'}
          </div>
          <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Set <code>GEMINI_API_KEY</code> in server environment / <code>.env</code>
          </div>
          <button
            type="button"
            disabled={testingHealth || !integrations?.geminiConfigured}
            onClick={() => void handleTestGemini()}
            className="mt-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px] hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-50"
          >
            {testingHealth ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Activity className="w-3 h-3" />
            )}
            Test Gemini Connection
          </button>
          {healthResult && (
            <div
              className={`font-mono text-[11px] ${
                healthResult.ok
                  ? 'text-light-bullish dark:text-dark-bullish'
                  : 'text-light-bearish dark:text-dark-bearish'
              }`}
            >
              {healthResult.ok
                ? `OK · ${healthResult.model} · ${healthResult.latencyMs}ms`
                : `Failed · ${healthResult.error || 'Unavailable'}`}
            </div>
          )}
        </div>

        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-1">
          <div className="flex items-center gap-2 font-label text-label-sm">
            <Calendar className="w-4 h-4" /> Economic Calendar
          </div>
          <div
            className={`font-mono text-mono-md ${
              integrations?.forexFactoryConfigured
                ? 'text-light-bullish dark:text-dark-bullish'
                : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
            }`}
          >
            {integrations?.forexFactoryConfigured ? 'Forex Factory' : 'Manual Entry'}
          </div>
          <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {integrations?.forexFactoryConfigured
              ? integrations.forexFactoryLastSync
                ? `Auto-sync (4h) · ${formatUtcDateTime(integrations.forexFactoryLastSync)}`
                : 'Auto-sync active (4h)'
              : 'Feed unavailable'}
          </div>
        </div>

        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-1">
          <div className="flex items-center gap-2 font-label text-label-sm">
            <Server className="w-4 h-4" /> Repository Control
          </div>
          <div className="font-mono text-mono-md">
            {integrations?.githubConfigured ? 'Server Configured' : 'Not Set'}
          </div>
          <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Server environment only
          </div>
        </div>
      </section>

      {/* General & AI Configuration Form */}
      {settings && (
        <form
          onSubmit={handleSave}
          className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md"
        >
          <h3 className="font-title text-title-lg">Workspace &amp; AI Configuration</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-gutter-md">
            <div>
              <label className="block font-label text-label-sm mb-1">Workspace Label</label>
              <input
                value={settings.workspaceName}
                onChange={(e) => setSettings({ ...settings, workspaceName: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Default Instrument</label>
              <select
                value={settings.defaultInstrument}
                onChange={(e) => setSettings({ ...settings, defaultInstrument: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                {instruments.map((i) => (
                  <option key={i.instrument_id} value={i.instrument_id}>
                    {i.instrument_id} — {i.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Default Timezone</label>
              <input
                value={settings.defaultTimezone}
                onChange={(e) => setSettings({ ...settings, defaultTimezone: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>

            <div>
              <label className="block font-label text-label-sm mb-1">Market Analysis Model</label>
              <select
                value={settings.analysisModel}
                onChange={(e) => setSettings({ ...settings, analysisModel: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                <option value="gemini-helium">gemini-helium</option>
                <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Learning Assistant Model</label>
              <select
                value={settings.learningModel}
                onChange={(e) => setSettings({ ...settings, learningModel: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                <option value="gemini-helium">gemini-helium</option>
                <option value="gemini-4-hydrogen">gemini-4-hydrogen</option>
                <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Appearance Theme</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onSetTheme('dark')}
                  className={`flex-1 py-1.5 rounded border font-label text-label-sm ${
                    theme === 'dark'
                      ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary border-transparent'
                      : 'border-light-outline-variant dark:border-dark-outline-variant'
                  }`}
                >
                  Dark
                </button>
                <button
                  type="button"
                  onClick={() => onSetTheme('light')}
                  className={`flex-1 py-1.5 rounded border font-label text-label-sm ${
                    theme === 'light'
                      ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary border-transparent'
                      : 'border-light-outline-variant dark:border-dark-outline-variant'
                  }`}
                >
                  Light
                </button>
              </div>
            </div>

            <div>
              <label className="block font-label text-label-sm mb-1">Monthly Budget Cap (USD Estimate)</label>
              <input
                type="number"
                min="0"
                step="0.5"
                value={settings.monthlyBudgetUsd}
                onChange={(e) => setSettings({ ...settings, monthlyBudgetUsd: Number(e.target.value) })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Warning Threshold (%)</label>
              <input
                type="number"
                min="1"
                max="100"
                value={settings.budgetWarningPct}
                onChange={(e) => setSettings({ ...settings, budgetWarningPct: Number(e.target.value) })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-1.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
            </div>
          </div>
          {/* Per-Model Editable Pricing Table (#6) */}
          <div className="pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant space-y-2">
            <div>
              <h4 className="font-title text-title-md">Estimated Pricing per 1M Tokens (USD)</h4>
              <p className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Adjust these rates to match your actual provider billing tier. Changes apply to new requests logged in <code>ai_usage_logs</code>.
              </p>
            </div>
            <div className="overflow-x-auto border border-light-outline-variant dark:border-dark-outline-variant rounded">
              <table className="w-full text-left border-collapse font-mono text-mono-sm">
                <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm">
                  <tr>
                    <th className="px-3 py-1.5">Model ID</th>
                    <th className="px-3 py-1.5">Input USD / 1M</th>
                    <th className="px-3 py-1.5">Output USD / 1M</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                  {Array.from(
                    new Set([
                      'gemini-helium',
                      'gemini-4-hydrogen',
                      'gemini-3.5-flash-lite',
                      integrations?.embeddingModel || 'gemini-embedding-2',
                      ...Object.keys(settings.customPricing ?? {}),
                    ])
                  ).map((modelId) => {
                    const row = settings.customPricing?.[modelId] ?? {
                      inputPerMillionUsd: 0,
                      outputPerMillionUsd: 0,
                    };
                    return (
                      <tr key={modelId}>
                        <td className="px-3 py-1.5">{modelId}</td>
                        <td className="px-3 py-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.inputPerMillionUsd}
                            onChange={(e) =>
                              updateModelPricing(
                                modelId,
                                'inputPerMillionUsd',
                                Number(e.target.value)
                              )
                            }
                            className="w-28 px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low"
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.outputPerMillionUsd}
                            onChange={(e) =>
                              updateModelPricing(
                                modelId,
                                'outputPerMillionUsd',
                                Number(e.target.value)
                              )
                            }
                            className="w-28 px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {integrations && (
            <div className="pt-gutter-sm border-t border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant flex flex-wrap gap-gutter-md">
              <span>Embedding: {integrations.embeddingModel}</span>
              <span>Prompt Version: {integrations.promptVersion}</span>
              <span>Rule Version: {integrations.ruleVersion}</span>
            </div>
          )}
        </form>
      )}

      {/* API Usage & Cost Dashboard */}
      <section className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-title text-title-lg">AI Usage &amp; Estimated Cost Dashboard</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {usage?.pricingNote || 'Logged from live server-side Gemini requests in ai_usage_logs.'}
            </p>
          </div>
        </div>

        {usage?.month.warningTriggered && (
          <div className="px-gutter-md py-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container flex items-center gap-2 font-body text-body-sm">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              Monthly estimated usage has reached <strong>{usage.month.budgetUsedPct}%</strong> of your ${usage.month.budgetUsd.toFixed(2)} cap.
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md font-mono tabular-nums">
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">This Month Est.</div>
            <div className="text-mono-lg">${(usage?.month.month_cost_usd ?? 0).toFixed(5)}</div>
            <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {usage?.month.budgetUsedPct ?? 0}% of ${usage?.month.budgetUsd ?? 0}
            </div>
          </div>
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Total Requests</div>
            <div className="text-mono-lg">{usage?.totals.total_requests ?? 0}</div>
            <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {usage?.totals.error_count ?? 0} error(s)
            </div>
          </div>
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Tokens In / Out</div>
            <div className="text-mono-md">
              {(usage?.totals.tokens_in ?? 0).toLocaleString()} / {(usage?.totals.tokens_out ?? 0).toLocaleString()}
            </div>
          </div>
          <div className="p-gutter-md rounded bg-light-surface-container-low dark:bg-dark-surface-container-low">
            <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Knowledge Chunks</div>
            <div className="text-mono-lg">{kbSummary?.total_chunks ?? 0}</div>
            <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              {kbSummary?.embedded_chunks ?? 0} embedded
            </div>
          </div>
        </div>

        {usage && usage.logs.length > 0 ? (
          <div className="overflow-x-auto border border-light-outline-variant dark:border-dark-outline-variant rounded">
            <table className="w-full text-left border-collapse font-mono text-mono-sm">
              <thead className="bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm">
                <tr>
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">Model</th>
                  <th className="px-3 py-2 text-right">Tokens</th>
                  <th className="px-3 py-2 text-right">Est. Cost</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {usage.logs.slice(0, 20).map((log) => (
                  <tr key={log.usage_id}>
                    <td className="px-3 py-2 whitespace-nowrap">{formatUtcDateTime(log.created_at)}</td>
                    <td className="px-3 py-2">{log.request_type}</td>
                    <td className="px-3 py-2">{log.model_id}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{log.total_tokens.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right tabular-nums">${Number(log.estimated_cost_usd).toFixed(6)}</td>
                    <td className="px-3 py-2">{log.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            No AI API requests have been logged yet.
          </p>
        )}
      </section>
    </main>
  );
}
