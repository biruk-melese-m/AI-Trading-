import { useEffect, useState, useCallback } from 'react';
import { Plus, Trash2, Link2, Save, X, Upload, Download, Loader2 } from 'lucide-react';
import { apiFetch, formatCurrency, formatPrice, formatR, formatUtcDateTime } from '../lib/api';
import type {
  CsvImportSummary,
  ExecutionStatus,
  Instrument,
  JournalTrade,
  PartialExit,
  PrefillJournalPlan,
} from '../types';

interface TradingJournalPageProps {
  instruments: Instrument[];
  defaultInstrument: string;
  selectedTradeId: string | null;
  onSelectTrade: (id: string | null) => void;
  prefillPlan: PrefillJournalPlan | null;
  onClearPrefill: () => void;
  onOpenAnalysis: (analysisId: string) => void;
}

interface FormState {
  plan_id: string | null;
  instrument_id: string;
  direction: 'LONG' | 'SHORT';
  setup_type: string;
  session_label: string;
  execution_status: ExecutionStatus;
  actual_entry: string;
  actual_exit: string;
  planned_stop_loss: string;
  partial_exits: PartialExit[];
  fees_usd: string;
  slippage_ticks: string;
  quantity: string;
  trade_date: string;
  notes: string;
}

function emptyForm(defaultInst: string): FormState {
  return {
    plan_id: null,
    instrument_id: defaultInst || 'NQ',
    direction: 'LONG',
    setup_type: '',
    session_label: 'NY AM Killzone',
    execution_status: 'TAKEN',
    actual_entry: '',
    actual_exit: '',
    planned_stop_loss: '',
    partial_exits: [],
    fees_usd: '0',
    slippage_ticks: '0',
    quantity: '1',
    trade_date: new Date().toISOString().slice(0, 16),
    notes: '',
  };
}

export function TradingJournalPage({
  instruments,
  defaultInstrument,
  selectedTradeId,
  onSelectTrade,
  prefillPlan,
  onClearPrefill,
  onOpenAnalysis,
}: TradingJournalPageProps) {
  const [trades, setTrades] = useState<JournalTrade[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm(defaultInstrument));
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [importCsvText, setImportCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [importSummary, setImportSummary] = useState<CsvImportSummary | null>(null);

  const loadTrades = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await apiFetch<JournalTrade[]>('/api/journal');
      setTrades(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load trading journal.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTrades();
  }, [loadTrades]);

  useEffect(() => {
    if (prefillPlan) {
      setEditingId(null);
      setForm({
        ...emptyForm(prefillPlan.instrument_id),
        plan_id: prefillPlan.plan_id,
        instrument_id: prefillPlan.instrument_id,
        direction: prefillPlan.direction,
        setup_type: prefillPlan.setup_type,
        session_label: prefillPlan.session_label || 'NY AM Killzone',
        actual_entry: prefillPlan.planned_entry !== null ? String(prefillPlan.planned_entry) : '',
        planned_stop_loss:
          prefillPlan.planned_stop_loss !== null ? String(prefillPlan.planned_stop_loss) : '',
      });
      setShowForm(true);
    }
  }, [prefillPlan]);

  useEffect(() => {
    if (selectedTradeId && trades.length > 0) {
      const found = trades.find((t) => t.trade_id === selectedTradeId);
      if (found) {
        startEdit(found);
      }
    }
  }, [selectedTradeId, trades]);

  const startNew = () => {
    onClearPrefill();
    onSelectTrade(null);
    setEditingId(null);
    setForm(emptyForm(defaultInstrument));
    setShowForm(true);
  };

  const startEdit = (t: JournalTrade) => {
    setEditingId(t.trade_id);
    setForm({
      plan_id: t.plan_id,
      instrument_id: t.instrument_id || defaultInstrument || 'NQ',
      direction: t.direction || 'LONG',
      setup_type: t.setup_type || '',
      session_label: t.session_label || '',
      execution_status: t.execution_status,
      actual_entry: t.actual_entry !== null ? String(t.actual_entry) : '',
      actual_exit: t.actual_exit !== null ? String(t.actual_exit) : '',
      planned_stop_loss: t.planned_stop_loss !== null ? String(t.planned_stop_loss) : '',
      partial_exits: Array.isArray(t.partial_exits_json) ? t.partial_exits_json : [],
      fees_usd: String(t.fees_usd ?? 0),
      slippage_ticks: String(t.slippage_ticks ?? 0),
      quantity: String(t.quantity ?? 1),
      trade_date: t.trade_date ? new Date(t.trade_date).toISOString().slice(0, 16) : new Date().toISOString().slice(0, 16),
      notes: t.notes || '',
    });
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    const numOrNull = (s: string) => {
      const trimmed = s.trim();
      if (!trimmed) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) ? n : null;
    };

    const payload = {
      plan_id: form.plan_id,
      instrument_id: form.instrument_id,
      direction: form.direction,
      setup_type: form.setup_type.trim(),
      session_label: form.session_label.trim(),
      execution_status: form.execution_status,
      actual_entry: numOrNull(form.actual_entry),
      actual_exit: numOrNull(form.actual_exit),
      planned_stop_loss: numOrNull(form.planned_stop_loss),
      partial_exits: form.partial_exits.filter((p) => Number.isFinite(p.price) && p.percent > 0),
      fees_usd: Number(form.fees_usd) || 0,
      slippage_ticks: Number(form.slippage_ticks) || 0,
      quantity: Number(form.quantity) || 1,
      trade_date: new Date(form.trade_date).toISOString(),
      notes: form.notes,
    };

    try {
      if (editingId) {
        await apiFetch(`/api/journal/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/journal', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowForm(false);
      setEditingId(null);
      onClearPrefill();
      onSelectTrade(null);
      await loadTrades();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save journal entry.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tradeId: string) => {
    try {
      await apiFetch(`/api/journal/${tradeId}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      if (editingId === tradeId) {
        setShowForm(false);
        setEditingId(null);
      }
      await loadTrades();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete trade.');
    }
  };

  const addPartialExit = () => {
    setForm((prev) => ({
      ...prev,
      partial_exits: [...prev.partial_exits, { price: 0, percent: 50, note: '' }],
    }));
  };

  const updatePartial = (idx: number, patch: Partial<PartialExit>) => {
    setForm((prev) => ({
      ...prev,
      partial_exits: prev.partial_exits.map((p, i) => (i === idx ? { ...p, ...patch } : p)),
    }));
  };

  const removePartial = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      partial_exits: prev.partial_exits.filter((_, i) => i !== idx),
    }));
  };

  const handleImportCsvFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setImportCsvText(text);
    setImportSummary(null);
  };

  const handleRunImportCsv = async () => {
    if (!importCsvText.trim()) return;
    setImporting(true);
    setError(null);
    setImportSummary(null);
    try {
      const summary = await apiFetch<CsvImportSummary>('/api/journal/import-csv', {
        method: 'POST',
        body: JSON.stringify({ csvText: importCsvText }),
      });
      setImportSummary(summary);
      await loadTrades();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      <div className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Trading Journal
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Manual trade execution records stored separately from immutable AI predictions. R-multiples and USD P&amp;L are computed deterministically on save.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-xs">
          <button
            type="button"
            onClick={() => {
              setShowImport((v) => !v);
              setImportSummary(null);
            }}
            className="inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
          >
            <Upload className="w-3.5 h-3.5" /> Import CSV
          </button>
          <a
            href="/api/journal/export?format=csv"
            download="ict-trading-journal.csv"
            className="inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </a>
          <a
            href="/api/journal/export?format=json"
            download="ict-trading-journal.json"
            className="inline-flex items-center gap-1 px-gutter-sm py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
          >
            <Download className="w-3.5 h-3.5" /> JSON
          </a>
          <button
            type="button"
            onClick={startNew}
            className="inline-flex items-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md"
          >
            <Plus className="w-4 h-4" /> Log Trade Execution
          </button>
        </div>
      </div>

      {showImport && (
        <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface space-y-gutter-sm">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-title text-title-md">Import Trades from Broker CSV</h3>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Supports common NinjaTrader, Tradovate, TradingView, or generic CSV columns (date, symbol/instrument, side/direction, entry, stop, exit, qty, fees, setup, notes).
              </p>
            </div>
            <button type="button" onClick={() => setShowImport(false)} aria-label="Close import panel">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-gutter-sm">
            <label className="inline-flex items-center gap-1.5 px-gutter-sm py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> Choose CSV File
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => {
                  void handleImportCsvFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            <span className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Example: date,instrument,direction,entry,stop,exit,qty,fees,setup
            </span>
          </div>
          <textarea
            rows={5}
            value={importCsvText}
            onChange={(e) => setImportCsvText(e.target.value)}
            placeholder="Paste CSV rows here or choose a file above..."
            className="w-full px-2.5 py-2 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
          />
          {importSummary && (
            <div className="p-gutter-sm rounded border border-light-bullish dark:border-dark-bullish bg-light-bullish-container/40 dark:bg-dark-bullish-container/40 font-body text-body-sm space-y-1">
              <div>
                Imported <strong>{importSummary.imported}</strong> trade(s); skipped <strong>{importSummary.skipped}</strong> row(s).
              </div>
              {importSummary.errors.length > 0 && (
                <ul className="list-disc list-inside font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  {importSummary.errors.map((errLine, idx) => (
                    <li key={idx}>{errLine}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex justify-end gap-gutter-sm">
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="px-gutter-md py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!importCsvText.trim() || importing}
              onClick={() => void handleRunImportCsv()}
              className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm disabled:opacity-50"
            >
              {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Import Trades
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
          {error}
        </div>
      )}

      {/* Entry / Edit Form */}
      {showForm && (
        <form
          onSubmit={handleSave}
          className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md"
        >
          <div className="flex items-center justify-between">
            <h3 className="font-headline text-headline-md">
              {editingId ? 'Edit Trade Execution' : form.plan_id ? 'Log Execution Linked to AI Plan' : 'New Standalone Execution'}
            </h3>
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
                onClearPrefill();
                onSelectTrade(null);
              }}
              aria-label="Close form"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-sm">
            <div>
              <label className="block font-label text-label-sm mb-1">Instrument</label>
              <select
                value={form.instrument_id}
                onChange={(e) => setForm({ ...form, instrument_id: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                {instruments.map((inst) => (
                  <option key={inst.instrument_id} value={inst.instrument_id}>
                    {inst.instrument_id} (${inst.point_value}/pt)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Direction</label>
              <select
                value={form.direction}
                onChange={(e) => setForm({ ...form, direction: e.target.value as 'LONG' | 'SHORT' })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                <option value="LONG">LONG</option>
                <option value="SHORT">SHORT</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Execution Status</label>
              <select
                value={form.execution_status}
                onChange={(e) => setForm({ ...form, execution_status: e.target.value as ExecutionStatus })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                <option value="TAKEN">TAKEN</option>
                <option value="SKIPPED">SKIPPED</option>
                <option value="MISSED">MISSED</option>
                <option value="CANCELLED">CANCELLED</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Trade Date</label>
              <input
                type="datetime-local"
                value={form.trade_date}
                onChange={(e) => setForm({ ...form, trade_date: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>

            <div>
              <label className="block font-label text-label-sm mb-1">Actual Entry</label>
              <input
                type="number"
                step="any"
                value={form.actual_entry}
                onChange={(e) => setForm({ ...form, actual_entry: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Planned Stop Loss</label>
              <input
                type="number"
                step="any"
                value={form.planned_stop_loss}
                onChange={(e) => setForm({ ...form, planned_stop_loss: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Final Exit</label>
              <input
                type="number"
                step="any"
                value={form.actual_exit}
                onChange={(e) => setForm({ ...form, actual_exit: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Contracts / Qty</label>
              <input
                type="number"
                step="any"
                min="0.01"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>

            <div>
              <label className="block font-label text-label-sm mb-1">Setup Type</label>
              <input
                type="text"
                value={form.setup_type}
                onChange={(e) => setForm({ ...form, setup_type: e.target.value })}
                placeholder="e.g. Silver Bullet / FVG"
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Session</label>
              <input
                type="text"
                value={form.session_label}
                onChange={(e) => setForm({ ...form, session_label: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Fees (USD)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={form.fees_usd}
                onChange={(e) => setForm({ ...form, fees_usd: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Slippage (Ticks)</label>
              <input
                type="number"
                step="any"
                value={form.slippage_ticks}
                onChange={(e) => setForm({ ...form, slippage_ticks: e.target.value })}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
          </div>

          {/* Partial Exits Editor */}
          <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low flex flex-col gap-gutter-xs">
            <div className="flex items-center justify-between">
              <span className="font-label text-label-sm">Partial Exits (optional)</span>
              <button
                type="button"
                onClick={addPartialExit}
                className="font-label text-label-sm underline"
              >
                + Add Partial
              </button>
            </div>
            {form.partial_exits.map((p, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-gutter-xs items-center">
                <input
                  type="number"
                  step="any"
                  placeholder="Exit Price"
                  value={p.price}
                  onChange={(e) => updatePartial(idx, { price: Number(e.target.value) })}
                  className="col-span-4 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  max="100"
                  placeholder="% Size"
                  value={p.percent}
                  onChange={(e) => updatePartial(idx, { percent: Number(e.target.value) })}
                  className="col-span-3 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-mono-sm"
                />
                <input
                  type="text"
                  placeholder="Note"
                  value={p.note || ''}
                  onChange={(e) => updatePartial(idx, { note: e.target.value })}
                  className="col-span-4 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <button type="button" onClick={() => removePartial(idx)} className="col-span-1 flex justify-center">
                  <Trash2 className="w-4 h-4 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                </button>
              </div>
            ))}
          </div>

          <div>
            <label className="block font-label text-label-sm mb-1">Execution Notes</label>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Psychology, management adjustments, rule deviations..."
              className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
            />
          </div>

          <div className="flex justify-end gap-gutter-sm">
            <button
              type="button"
              onClick={() => {
                setShowForm(false);
                setEditingId(null);
                onClearPrefill();
              }}
              className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-md"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Trade'}
            </button>
          </div>
        </form>
      )}

      {/* Journal Table */}
      <div className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-x-auto">
        {loading ? (
          <div className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Loading journal trades...
          </div>
        ) : trades.length === 0 ? (
          <div className="p-gutter-xl text-center flex flex-col items-center gap-gutter-sm">
            <p className="font-title text-title-md">No journal trades logged yet</p>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-md">
              Log taken, skipped, or missed trades manually or directly from a saved VALID_SETUP analysis plan.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead className="border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <tr>
                <th className="px-gutter-md py-gutter-sm">Date</th>
                <th className="px-gutter-md py-gutter-sm">Instrument</th>
                <th className="px-gutter-md py-gutter-sm">Side / Status</th>
                <th className="px-gutter-md py-gutter-sm">Setup</th>
                <th className="px-gutter-md py-gutter-sm">Entry / Stop / Exit</th>
                <th className="px-gutter-md py-gutter-sm text-right">R-Mult</th>
                <th className="px-gutter-md py-gutter-sm text-right">USD P&amp;L</th>
                <th className="px-gutter-md py-gutter-sm text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant font-body text-body-sm">
              {trades.map((t) => (
                <tr key={t.trade_id} className="hover:bg-light-surface-container-low dark:hover:bg-dark-surface-container-low">
                  <td className="px-gutter-md py-gutter-sm font-mono text-mono-sm whitespace-nowrap">
                    {formatUtcDateTime(t.trade_date)}
                  </td>
                  <td className="px-gutter-md py-gutter-sm font-mono text-mono-sm font-semibold">
                    {t.instrument_id || '—'}
                    {t.analysis_id && (
                      <button
                        type="button"
                        onClick={() => onOpenAnalysis(t.analysis_id!)}
                        title="Open linked immutable AI analysis"
                        className="ml-1.5 inline-flex items-center text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                  <td className="px-gutter-md py-gutter-sm font-mono text-mono-sm whitespace-nowrap">
                    {t.direction || '—'} · {t.execution_status}
                  </td>
                  <td className="px-gutter-md py-gutter-sm truncate max-w-[160px]">
                    {t.setup_type || '—'}
                  </td>
                  <td className="px-gutter-md py-gutter-sm font-mono text-mono-sm tabular-nums whitespace-nowrap">
                    {formatPrice(t.actual_entry)} / {formatPrice(t.planned_stop_loss)} / {formatPrice(t.actual_exit)}
                  </td>
                  <td
                    className={`px-gutter-md py-gutter-sm font-mono text-mono-sm tabular-nums text-right ${
                      (t.result_r ?? 0) > 0
                        ? 'text-light-bullish dark:text-dark-bullish'
                        : (t.result_r ?? 0) < 0
                          ? 'text-light-bearish dark:text-dark-bearish'
                          : ''
                    }`}
                  >
                    {formatR(t.result_r)}
                  </td>
                  <td
                    className={`px-gutter-md py-gutter-sm font-mono text-mono-sm tabular-nums text-right ${
                      (t.result_usd ?? 0) > 0
                        ? 'text-light-bullish dark:text-dark-bullish'
                        : (t.result_usd ?? 0) < 0
                          ? 'text-light-bearish dark:text-dark-bearish'
                          : ''
                    }`}
                  >
                    {formatCurrency(t.result_usd)}
                  </td>
                  <td className="px-gutter-md py-gutter-sm text-right whitespace-nowrap">
                    {confirmDeleteId === t.trade_id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDelete(t.trade_id)}
                          className="px-2 py-0.5 rounded bg-light-bearish dark:bg-dark-bearish text-white font-label text-label-sm"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(t)}
                          className="font-label text-label-sm underline"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(t.trade_id)}
                          aria-label="Delete trade"
                          className="text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  );
}
