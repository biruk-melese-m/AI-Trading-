import { useEffect, useState, useCallback } from 'react';
import {
  Search,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Plus,
  Loader2,
  AlertCircle,
  Database,
  BookOpen,
  MessageSquare,
  Upload,
  FileText,
  ChevronDown,
  ChevronUp,
  Pencil,
  Trash2,
  RefreshCw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  safeExternalHref,
  type ApprovalStatus,
  type KnowledgeChunkItem,
  type KnowledgeLabel,
  type KnowledgeLesson,
  type KnowledgeSource,
  type KnowledgeSummary,
  type ExtractedPrinciple,
} from '../types';

interface KnowledgeBasePageProps {
  geminiConfigured: boolean;
  onNavigateSettings: () => void;
}

interface AskResponse {
  result: {
    answer: string;
    citations: Array<{
      source_ref: string;
      quote_or_summary: string;
      knowledge_label: string;
    }>;
    has_sufficient_sources: boolean;
    missing_coverage: string | null;
    follow_up_questions: string[];
  };
  modelId: string;
  retrievalMode: string;
  costUsd: number;
  retrievedChunks: Array<{
    chunk_id: string;
    source_title: string;
    lesson_title: string;
    creator: string;
    lesson_url: string | null;
    timestamp_start: string | null;
    timestamp_end: string | null;
    knowledge_label: string;
    content: string;
  }>;
}

export function KnowledgeBasePage({
  geminiConfigured,
  onNavigateSettings,
}: KnowledgeBasePageProps) {
  const [tab, setTab] = useState<'repository' | 'ingest' | 'assistant'>('repository');
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [lessons, setLessons] = useState<KnowledgeLesson[]>([]);
  const [chunks, setChunks] = useState<KnowledgeChunkItem[]>([]);
  const [summary, setSummary] = useState<KnowledgeSummary | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New source form
  const [showSourceForm, setShowSourceForm] = useState(false);
  const [srcTitle, setSrcTitle] = useState('');
  const [srcCreator, setSrcCreator] = useState('ICT');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcType, setSrcType] = useState('video_series');
  const [srcNotes, setSrcNotes] = useState('');

  // Ingestion form
  const [ingSourceId, setIngSourceId] = useState('');
  const [ingTitle, setIngTitle] = useState('');
  const [ingUrl, setIngUrl] = useState('');
  const [ingCategory, setIngCategory] = useState('Market Structure');
  const [ingLabel, setIngLabel] = useState<KnowledgeLabel>('source_statement');
  const [ingConcepts, setIngConcepts] = useState('');
  const [ingTimeframes, setIngTimeframes] = useState('');
  const [ingStart, setIngStart] = useState('');
  const [ingEnd, setIngEnd] = useState('');
  const [ingContent, setIngContent] = useState('');
  const [ingSubmitting, setIngSubmitting] = useState(false);
  const [backfilling, setBackfilling] = useState(false);

  // Learning Assistant state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState<AskResponse | null>(null);
  const [askError, setAskError] = useState<string | null>(null);

  // Transcript File Receiver inside Source Approval Registry
  const [txTargetSourceId, setTxTargetSourceId] = useState('');
  const [txUploading, setTxUploading] = useState(false);
  const [txDragging, setTxDragging] = useState(false);
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);

  // Inline edit / delete state (#5)
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [editSrcTitle, setEditSrcTitle] = useState('');
  const [editSrcCreator, setEditSrcCreator] = useState('');
  const [editSrcUrl, setEditSrcUrl] = useState('');
  const [editSrcType, setEditSrcType] = useState('video_series');
  const [editSrcNotes, setEditSrcNotes] = useState('');
  const [confirmDeleteSourceId, setConfirmDeleteSourceId] = useState<string | null>(null);

  const [editingLessonId, setEditingLessonId] = useState<string | null>(null);
  const [editLessonTitle, setEditLessonTitle] = useState('');
  const [editLessonCategory, setEditLessonCategory] = useState('');
  const [reextractingLessonId, setReextractingLessonId] = useState<string | null>(null);
  const [confirmDeleteLessonId, setConfirmDeleteLessonId] = useState<string | null>(null);

  const [editingChunkId, setEditingChunkId] = useState<string | null>(null);
  const [editChunkLabel, setEditChunkLabel] = useState<KnowledgeLabel>('source_statement');
  const [editChunkStatus, setEditChunkStatus] = useState<ApprovalStatus>('pending');
  const [editChunkConcepts, setEditChunkConcepts] = useState('');
  const [editChunkTimeframes, setEditChunkTimeframes] = useState('');
  const [confirmDeleteChunkId, setConfirmDeleteChunkId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [srcRes, lesRes, chkRes, sumRes] = await Promise.all([
        apiFetch<KnowledgeSource[]>('/api/knowledge/sources'),
        apiFetch<KnowledgeLesson[]>('/api/knowledge/lessons'),
        apiFetch<KnowledgeChunkItem[]>(
          `/api/knowledge/search?q=${encodeURIComponent(searchQuery.trim())}`
        ),
        apiFetch<KnowledgeSummary>('/api/knowledge/summary'),
      ]);
      setSources(srcRes);
      setLessons(lesRes);
      setChunks(chkRes);
      setSummary(sumRes);
      if (!ingSourceId && srcRes.length > 0) {
        const firstApproved = srcRes.find((s) => s.approval_status === 'approved') ?? srcRes[0];
        setIngSourceId(firstApproved.source_id);
      }
      if (!txTargetSourceId && srcRes.length > 0) {
        const firstApproved = srcRes.find((s) => s.approval_status === 'approved') ?? srcRes[0];
        setTxTargetSourceId(firstApproved.source_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load knowledge base.');
    }
  }, [searchQuery, ingSourceId, txTargetSourceId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/knowledge/sources', {
        method: 'POST',
        body: JSON.stringify({
          title: srcTitle,
          creator: srcCreator,
          url: srcUrl || null,
          source_type: srcType,
          approval_status: 'pending',
          notes: srcNotes,
        }),
      });
      setSrcTitle('');
      setSrcUrl('');
      setSrcNotes('');
      setShowSourceForm(false);
      setNotice('Source added as pending approval.');
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add source.');
    }
  };

  const handleUpdateSourceStatus = async (sourceId: string, status: ApprovalStatus) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/sources/${sourceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ approval_status: status, cascadeChunks: true }),
      });
      setNotice(`Source marked as ${status} (chunks updated).`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update source.');
    }
  };

  const startEditSource = (s: KnowledgeSource) => {
    setEditingSourceId(s.source_id);
    setEditSrcTitle(s.title);
    setEditSrcCreator(s.creator);
    setEditSrcUrl(s.url || '');
    setEditSrcType(s.source_type);
    setEditSrcNotes(s.notes || '');
  };

  const handleSaveSourceEdit = async (sourceId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/sources/${sourceId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editSrcTitle,
          creator: editSrcCreator,
          url: editSrcUrl || null,
          source_type: editSrcType,
          notes: editSrcNotes,
        }),
      });
      setEditingSourceId(null);
      setNotice('Source updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update source.');
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/sources/${sourceId}`, { method: 'DELETE' });
      setConfirmDeleteSourceId(null);
      setNotice('Source deleted.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete source.');
    }
  };

  const startEditLesson = (l: KnowledgeLesson) => {
    setEditingLessonId(l.lesson_id);
    setEditLessonTitle(l.title);
    setEditLessonCategory(l.metadata_json?.category || '');
  };

  const handleSaveLessonEdit = async (lessonId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/lessons/${lessonId}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: editLessonTitle, category: editLessonCategory }),
      });
      setEditingLessonId(null);
      setNotice('Lesson updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lesson.');
    }
  };

  const handleDeleteLesson = async (lessonId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/lessons/${lessonId}`, { method: 'DELETE' });
      setConfirmDeleteLessonId(null);
      setNotice('Lesson and its chunks deleted.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete lesson.');
    }
  };

  const handleReextractLesson = async (lessonId: string) => {
    setReextractingLessonId(lessonId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        corePrinciples: ExtractedPrinciple[];
        extractionMethod: string;
        extractionWarning: string | null;
      }>(`/api/knowledge/lessons/${lessonId}/reextract`, { method: 'POST' });
      setNotice(
        `Re-extracted ${res.corePrinciples.length} verbatim quote(s) via ${res.extractionMethod}. ${res.extractionWarning || ''}`.trim()
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not re-extract principles.');
    } finally {
      setReextractingLessonId(null);
    }
  };

  const startEditChunk = (c: KnowledgeChunkItem) => {
    setEditingChunkId(c.chunk_id);
    setEditChunkLabel(c.knowledge_label);
    setEditChunkStatus(c.approval_status);
    setEditChunkConcepts((c.concept_tags ?? []).join(', '));
    setEditChunkTimeframes((c.timeframe_tags ?? []).join(', '));
  };

  const handleSaveChunkEdit = async (chunkId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/chunks/${chunkId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          knowledge_label: editChunkLabel,
          approval_status: editChunkStatus,
          concept_tags: editChunkConcepts
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          timeframe_tags: editChunkTimeframes
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      setEditingChunkId(null);
      setNotice('Chunk updated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update chunk.');
    }
  };

  const handleDeleteChunk = async (chunkId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/knowledge/chunks/${chunkId}`, { method: 'DELETE' });
      setConfirmDeleteChunkId(null);
      setNotice('Chunk deleted.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete chunk.');
    }
  };

  const handleTranscriptFile = async (file: File | undefined, sourceIdOverride?: string) => {
    if (!file) return;
    const targetId = sourceIdOverride || txTargetSourceId;
    if (!targetId) {
      setError('Select or create a source in the Source Approval Registry first.');
      return;
    }
    const lower = file.name.toLowerCase();
    const allowed = ['.txt', '.md', '.srt', '.vtt', '.csv'];
    if (!allowed.some((ext) => lower.endsWith(ext))) {
      setError('Please upload a .txt, .md, .srt, .vtt, or .csv transcript file.');
      return;
    }
    setTxUploading(true);
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const res = await apiFetch<{
        lessonId: string;
        lessonTitle: string;
        fileName: string;
        chunksCreated: number;
        chunksEmbedded: number;
        corePrinciples: ExtractedPrinciple[];
        extractionMethod: string;
        extractionWarning: string | null;
        embeddingWarning: string | null;
      }>('/api/knowledge/upload-transcript', {
        method: 'POST',
        body: JSON.stringify({
          sourceId: targetId,
          fileName: file.name,
          content: text,
          extractCorePrinciples: true,
        }),
      });
      setExpandedSourceId(targetId);
      setNotice(
        `Uploaded "${res.fileName}" → ${res.chunksCreated} verbatim chunk(s) & ${res.corePrinciples.length} core principle quote(s) (${res.extractionMethod}). ${res.extractionWarning || ''} ${res.embeddingWarning || ''}`.trim()
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transcript upload failed.');
    } finally {
      setTxUploading(false);
    }
  };

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    setIngSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        lessonId: string;
        chunksCreated: number;
        chunksEmbedded: number;
        embeddingsStatus: string;
        embeddingWarning: string | null;
      }>('/api/knowledge/ingest', {
        method: 'POST',
        body: JSON.stringify({
          sourceId: ingSourceId,
          lessonTitle: ingTitle,
          lessonUrl: ingUrl || null,
          category: ingCategory,
          knowledgeLabel: ingLabel,
          conceptTags: ingConcepts
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          timeframeTags: ingTimeframes
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          timestampStart: ingStart || null,
          timestampEnd: ingEnd || null,
          content: ingContent,
        }),
      });
      setIngTitle('');
      setIngUrl('');
      setIngContent('');
      setIngStart('');
      setIngEnd('');
      setNotice(
        `Ingested ${res.chunksCreated} chunk(s) (${res.chunksEmbedded} embedded). ${res.embeddingWarning || ''}`
      );
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ingestion failed.');
    } finally {
      setIngSubmitting(false);
    }
  };

  const handleBackfillEmbeddings = async () => {
    setBackfilling(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ embedded: number; failed: number; remaining: number; lastError: string | null }>(
        '/api/knowledge/embed-pending',
        { method: 'POST' }
      );
      setNotice(
        `Embedded ${res.embedded} chunk(s). Failed: ${res.failed}. Remaining unembedded: ${res.remaining}.${res.lastError ? ` Last error: ${res.lastError}` : ''}`
      );
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Embedding backfill failed.');
    } finally {
      setBackfilling(false);
    }
  };

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    setAskError(null);
    setAskResult(null);
    try {
      const res = await apiFetch<AskResponse>('/api/knowledge/ask', {
        method: 'POST',
        body: JSON.stringify({ question: question.trim() }),
      });
      setAskResult(res);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setAsking(false);
    }
  };

  return (
    <main className="flex-1 p-gutter-lg max-w-[1440px] w-full mx-auto flex flex-col gap-gutter-lg">
      <div className="flex flex-wrap items-end justify-between gap-gutter-md">
        <div>
          <h2 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            ICT Knowledge Base (RAG)
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Only approved sources and chunks are retrieved during live market analysis and learning queries.
          </p>
        </div>

        <div className="inline-flex rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface p-0.5">
          {[
            { id: 'repository', label: 'Sources & Chunks', icon: BookOpen },
            { id: 'ingest', label: 'Ingest Material', icon: Database },
            { id: 'assistant', label: 'Learning Assistant', icon: MessageSquare },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-sm font-label text-label-sm ${
                  tab === item.id
                    ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live DB Counts Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-gutter-md">
        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Approved Sources</div>
          <div className="font-mono text-mono-lg tabular-nums">{summary?.approved_sources ?? '—'}</div>
        </div>
        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Pending Sources</div>
          <div className="font-mono text-mono-lg tabular-nums">{summary?.pending_sources ?? '—'}</div>
        </div>
        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Lessons / Chunks</div>
          <div className="font-mono text-mono-lg tabular-nums">
            {summary ? `${summary.total_lessons} / ${summary.total_chunks}` : '—'}
          </div>
        </div>
        <div className="p-gutter-md rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface">
          <div className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">Embedded (pgvector)</div>
          <div className="font-mono text-mono-lg tabular-nums">{summary?.embedded_chunks ?? '—'}</div>
        </div>
      </section>

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
          {error}
        </div>
      )}
      {notice && (
        <div className="px-gutter-md py-gutter-sm rounded border border-light-bullish dark:border-dark-bullish bg-light-bullish-container dark:bg-dark-bullish-container text-light-on-bullish-container dark:text-dark-on-bullish-container font-body text-body-sm">
          {notice}
        </div>
      )}

      {/* TAB 1: REPOSITORY */}
      {tab === 'repository' && (
        <div className="flex flex-col gap-gutter-lg">
          <section className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface overflow-hidden">
            <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
              <h3 className="font-title text-title-lg">Source Approval Registry</h3>
              <button
                type="button"
                onClick={() => setShowSourceForm((v) => !v)}
                className="inline-flex items-center gap-1 px-gutter-sm py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
              >
                <Plus className="w-3.5 h-3.5" /> Add Source
              </button>
            </div>

            {showSourceForm && (
              <form
                onSubmit={handleCreateSource}
                className="p-gutter-md bg-light-surface-container-low dark:bg-dark-surface-container-low border-b border-light-outline-variant dark:border-dark-outline-variant grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-sm"
              >
                <input
                  required
                  value={srcTitle}
                  onChange={(e) => setSrcTitle(e.target.value)}
                  placeholder="Source title"
                  className="px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <input
                  required
                  value={srcCreator}
                  onChange={(e) => setSrcCreator(e.target.value)}
                  placeholder="Creator"
                  className="px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <input
                  value={srcUrl}
                  onChange={(e) => setSrcUrl(e.target.value)}
                  placeholder="https://... (optional)"
                  className="px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <select
                  value={srcType}
                  onChange={(e) => setSrcType(e.target.value)}
                  className="px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                >
                  <option value="video_series">video_series</option>
                  <option value="transcript">transcript</option>
                  <option value="notes">notes</option>
                  <option value="document">document</option>
                </select>
                <input
                  value={srcNotes}
                  onChange={(e) => setSrcNotes(e.target.value)}
                  placeholder="Notes on scope or verification status..."
                  className="sm:col-span-3 px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                />
                <button
                  type="submit"
                  className="px-gutter-md py-1.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm"
                >
                  Save Source
                </button>
              </form>
            )}

            {/* Transcript File Receiver Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setTxDragging(true);
              }}
              onDragLeave={() => setTxDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setTxDragging(false);
                const droppedFile = e.dataTransfer.files?.[0];
                void handleTranscriptFile(droppedFile);
              }}
              className={`p-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant transition-colors ${
                txDragging
                  ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high'
                  : 'bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <div className="flex items-center gap-gutter-sm min-w-0">
                  <div className="w-9 h-9 rounded border border-dashed border-light-outline dark:border-dark-outline flex items-center justify-center shrink-0">
                    {txUploading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface">
                      Transcript File Receiver (exact verbatim core principles)
                    </div>
                    <div className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      Drop or choose a <code>.txt</code>, <code>.md</code>, <code>.srt</code>, <code>.vtt</code>, or <code>.csv</code> transcript. Exact quotes are preserved word-for-word without paraphrasing.
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-gutter-xs shrink-0">
                  <select
                    value={txTargetSourceId}
                    onChange={(e) => setTxTargetSourceId(e.target.value)}
                    aria-label="Target source for transcript upload"
                    className="px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm max-w-[240px]"
                  >
                    {sources.map((s) => (
                      <option key={s.source_id} value={s.source_id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                  <label
                    className={`inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm cursor-pointer ${
                      txUploading || !txTargetSourceId ? 'opacity-50 pointer-events-none' : ''
                    }`}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {txUploading ? 'Extracting...' : 'Upload Transcript'}
                    <input
                      type="file"
                      accept=".txt,.md,.srt,.vtt,.csv,text/plain,text/markdown,text/csv"
                      className="sr-only"
                      disabled={txUploading || !txTargetSourceId}
                      onChange={(e) => {
                        void handleTranscriptFile(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
              {sources.map((s) => {
                const href = safeExternalHref(s.url);
                const sourceLessons = lessons.filter((l) => l.source_id === s.source_id);
                const principleCount = sourceLessons.reduce(
                  (sum, l) => sum + (l.metadata_json?.core_principles?.length ?? 0),
                  0
                );
                const isExpanded = expandedSourceId === s.source_id;
                return (
                  <div key={s.source_id} className="p-gutter-md flex flex-col gap-gutter-sm">
                    <div className="flex flex-wrap items-center justify-between gap-gutter-md">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-gutter-sm">
                          <span className="font-title text-title-md">{s.title}</span>
                          <span
                            className={`px-2 py-0.5 rounded-sm font-label text-label-sm ${
                              s.approval_status === 'approved'
                                ? 'bg-light-bullish-container dark:bg-dark-bullish-container text-light-on-bullish-container dark:text-dark-on-bullish-container'
                                : s.approval_status === 'rejected'
                                  ? 'bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container'
                                  : 'bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container'
                            }`}
                          >
                            {s.approval_status.toUpperCase()}
                          </span>
                          {href && (
                            <a href={href} target="_blank" rel="noreferrer" aria-label="Open source URL">
                              <ExternalLink className="w-3.5 h-3.5 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                            </a>
                          )}
                        </div>
                        <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                          {s.creator} · {s.source_type} · {s.lesson_count} lesson(s) · {s.chunk_count} chunk(s)
                          {principleCount > 0 ? ` · ${principleCount} verbatim principle(s)` : ''}
                          {s.notes ? ` — ${s.notes}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-gutter-xs shrink-0">
                        <label
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm cursor-pointer hover:bg-light-surface-container dark:hover:bg-dark-surface-container ${
                            txUploading ? 'opacity-50 pointer-events-none' : ''
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5" /> Attach File
                          <input
                            type="file"
                            accept=".txt,.md,.srt,.vtt,.csv,text/plain,text/markdown,text/csv"
                            className="sr-only"
                            disabled={txUploading}
                            onChange={(e) => {
                              void handleTranscriptFile(e.target.files?.[0], s.source_id);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {sourceLessons.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSourceId(isExpanded ? null : s.source_id)
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
                          >
                            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            Principles
                          </button>
                        )}
                        {s.approval_status !== 'approved' && (
                          <button
                            type="button"
                            onClick={() => handleUpdateSourceStatus(s.source_id, 'approved')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-light-bullish dark:border-dark-bullish text-light-bullish dark:text-dark-bullish font-label text-label-sm"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                          </button>
                        )}
                        {s.approval_status !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => handleUpdateSourceStatus(s.source_id, 'rejected')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm"
                          >
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditSource(s)}
                          title="Edit source"
                          aria-label="Edit source"
                          className="p-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {confirmDeleteSourceId === s.source_id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteSource(s.source_id)}
                              className="px-2 py-1 rounded bg-light-bearish dark:bg-dark-bearish text-white font-label text-[11px]"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteSourceId(null)}
                              className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px]"
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteSourceId(s.source_id)}
                            title="Delete source"
                            aria-label="Delete source"
                            className="p-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {editingSourceId === s.source_id && (
                      <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-xs">
                        <input
                          value={editSrcTitle}
                          onChange={(e) => setEditSrcTitle(e.target.value)}
                          placeholder="Source title"
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                        />
                        <input
                          value={editSrcCreator}
                          onChange={(e) => setEditSrcCreator(e.target.value)}
                          placeholder="Creator"
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                        />
                        <input
                          value={editSrcUrl}
                          onChange={(e) => setEditSrcUrl(e.target.value)}
                          placeholder="https://..."
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                        />
                        <select
                          value={editSrcType}
                          onChange={(e) => setEditSrcType(e.target.value)}
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                        >
                          <option value="video_series">video_series</option>
                          <option value="transcript">transcript</option>
                          <option value="notes">notes</option>
                          <option value="document">document</option>
                        </select>
                        <input
                          value={editSrcNotes}
                          onChange={(e) => setEditSrcNotes(e.target.value)}
                          placeholder="Notes"
                          className="sm:col-span-2 lg:col-span-3 px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm"
                        />
                        <div className="flex items-center gap-1 justify-end">
                          <button
                            type="button"
                            onClick={() => void handleSaveSourceEdit(s.source_id)}
                            className="px-3 py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-sm"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSourceId(null)}
                            className="px-2.5 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {isExpanded && sourceLessons.length > 0 && (
                      <div className="p-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low space-y-gutter-sm">
                        {sourceLessons.map((lesson) => {
                          const principles = lesson.metadata_json?.core_principles ?? [];
                          return (
                            <div key={lesson.lesson_id} className="space-y-1.5 pb-2 border-b last:border-b-0 border-light-outline-variant/60 dark:border-dark-outline-variant/60">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                {editingLessonId === lesson.lesson_id ? (
                                  <div className="flex flex-wrap items-center gap-1.5 flex-1">
                                    <input
                                      value={editLessonTitle}
                                      onChange={(e) => setEditLessonTitle(e.target.value)}
                                      className="px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm flex-1 min-w-[160px]"
                                    />
                                    <input
                                      value={editLessonCategory}
                                      onChange={(e) => setEditLessonCategory(e.target.value)}
                                      placeholder="Category"
                                      className="px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-body-sm w-[140px]"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => void handleSaveLessonEdit(lesson.lesson_id)}
                                      className="px-2 py-0.5 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-[11px]"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setEditingLessonId(null)}
                                      className="px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px]"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
                                    {lesson.title}
                                    {lesson.metadata_json?.file_name
                                      ? ` (${lesson.metadata_json.file_name})`
                                      : ''}
                                  </span>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {lesson.metadata_json?.extraction_method && (
                                    <span className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                                      {lesson.metadata_json.extraction_method}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    disabled={reextractingLessonId === lesson.lesson_id}
                                    onClick={() => void handleReextractLesson(lesson.lesson_id)}
                                    title="Re-extract verbatim core principles"
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px] disabled:opacity-50"
                                  >
                                    <RefreshCw
                                      className={`w-3 h-3 ${reextractingLessonId === lesson.lesson_id ? 'animate-spin' : ''}`}
                                    />
                                    Re-extract
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => startEditLesson(lesson)}
                                    aria-label="Edit lesson"
                                    className="p-1 rounded border border-light-outline-variant dark:border-dark-outline-variant"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                  {confirmDeleteLessonId === lesson.lesson_id ? (
                                    <span className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteLesson(lesson.lesson_id)}
                                        className="px-1.5 py-0.5 rounded bg-light-bearish dark:bg-dark-bearish text-white font-label text-[10px]"
                                      >
                                        Del
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteLessonId(null)}
                                        className="px-1.5 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[10px]"
                                      >
                                        No
                                      </button>
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteLessonId(lesson.lesson_id)}
                                      aria-label="Delete lesson"
                                      className="p-1 rounded border border-light-outline-variant dark:border-dark-outline-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                              {principles.length > 0 ? (
                                <ul className="space-y-1.5">
                                  {principles.map((p, idx) => (
                                    <li
                                      key={idx}
                                      className="pl-3 border-l-2 border-light-outline dark:border-dark-outline font-body text-body-sm text-light-on-surface dark:text-dark-on-surface"
                                    >
                                      {p.timestamp && (
                                        <span className="font-mono text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant mr-1.5">
                                          [{p.timestamp}]
                                        </span>
                                      )}
                                      <span>&ldquo;{p.exact_quote}&rdquo;</span>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                                  Raw text indexed ({lesson.chunk_count} chunk(s)); no verbatim rule lines matched automatically.
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col">
            <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant dark:border-dark-outline-variant flex flex-wrap items-center justify-between gap-gutter-sm">
              <h3 className="font-title text-title-lg">Indexed Chunks ({chunks.length})</h3>
              <div className="flex items-center gap-gutter-sm">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-light-on-surface-variant dark:text-dark-on-surface-variant" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Full-text search..."
                    className="pl-8 pr-3 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
                  />
                </div>
                {summary && summary.total_chunks > summary.embedded_chunks && (
                  <button
                    type="button"
                    disabled={backfilling || !geminiConfigured}
                    onClick={handleBackfillEmbeddings}
                    className="px-gutter-sm py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm disabled:opacity-50"
                  >
                    {backfilling ? 'Embedding...' : 'Embed Pending'}
                  </button>
                )}
              </div>
            </div>

            {chunks.length === 0 ? (
              <div className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No knowledge chunks ingested yet ({lessons.length} lessons). Use the <strong>Ingest Material</strong> tab to add verified ICT transcripts or study notes.
              </div>
            ) : (
              <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
                {chunks.map((c) => (
                  <div key={c.chunk_id} className="p-gutter-md flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-label text-label-sm">
                        {c.source_title} — {c.lesson_title}
                        {c.timestamp_start ? ` (${c.timestamp_start}${c.timestamp_end ? `–${c.timestamp_end}` : ''})` : ''}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                        <span>{c.knowledge_label}</span>
                        <span>{c.approval_status}</span>
                        <span>{c.is_embedded ? 'embedded' : 'text-only'}</span>
                        <button
                          type="button"
                          onClick={() => startEditChunk(c)}
                          aria-label="Edit chunk metadata"
                          className="p-1 rounded border border-light-outline-variant dark:border-dark-outline-variant hover:text-light-on-surface dark:hover:text-dark-on-surface"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        {confirmDeleteChunkId === c.chunk_id ? (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDeleteChunk(c.chunk_id)}
                              className="px-1.5 py-0.5 rounded bg-light-bearish dark:bg-dark-bearish text-white font-label text-[10px]"
                            >
                              Del
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteChunkId(null)}
                              className="px-1.5 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[10px]"
                            >
                              No
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteChunkId(c.chunk_id)}
                            aria-label="Delete chunk"
                            className="p-1 rounded border border-light-outline-variant dark:border-dark-outline-variant hover:text-light-bearish dark:hover:text-dark-bearish"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    {editingChunkId === c.chunk_id && (
                      <div className="p-2 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-1.5">
                        <select
                          value={editChunkLabel}
                          onChange={(e) => setEditChunkLabel(e.target.value as KnowledgeLabel)}
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-[11px]"
                        >
                          <option value="source_statement">source_statement</option>
                          <option value="structured_interpretation">structured_interpretation</option>
                          <option value="unverified">unverified</option>
                        </select>
                        <select
                          value={editChunkStatus}
                          onChange={(e) => setEditChunkStatus(e.target.value as ApprovalStatus)}
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-[11px]"
                        >
                          <option value="approved">approved</option>
                          <option value="pending">pending</option>
                          <option value="rejected">rejected</option>
                        </select>
                        <input
                          value={editChunkConcepts}
                          onChange={(e) => setEditChunkConcepts(e.target.value)}
                          placeholder="Concept tags (comma-sep)"
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-body text-[12px]"
                        />
                        <input
                          value={editChunkTimeframes}
                          onChange={(e) => setEditChunkTimeframes(e.target.value)}
                          placeholder="TF tags (1D, 4H, 15m)"
                          className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface font-mono text-[11px]"
                        />
                        <div className="flex items-center gap-1 justify-end">
                          <button
                            type="button"
                            onClick={() => void handleSaveChunkEdit(c.chunk_id)}
                            className="px-2.5 py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-[11px]"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingChunkId(null)}
                            className="px-2 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                    <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant whitespace-pre-wrap line-clamp-4">
                      {c.content}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: INGEST MATERIAL */}
      {tab === 'ingest' && (
        <form
          onSubmit={handleIngest}
          className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md max-w-4xl"
        >
          <div>
            <h3 className="font-headline text-headline-md">Ingest ICT Lesson / Transcript</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Text is split into overlapping chunks with SHA-256 hashes, indexed in Postgres full-text search, and embedded into pgvector (1536 dims) when GEMINI_API_KEY is configured.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
            <div>
              <label className="block font-label text-label-sm mb-1">Source Registry Entry</label>
              <select
                required
                value={ingSourceId}
                onChange={(e) => setIngSourceId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              >
                {sources.map((s) => (
                  <option key={s.source_id} value={s.source_id}>
                    [{s.approval_status}] {s.title} ({s.creator})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Lesson Title</label>
              <input
                required
                value={ingTitle}
                onChange={(e) => setIngTitle(e.target.value)}
                placeholder="e.g. 2022 Mentorship Episode 3"
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Knowledge Label</label>
              <select
                value={ingLabel}
                onChange={(e) => setIngLabel(e.target.value as KnowledgeLabel)}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              >
                <option value="source_statement">source_statement</option>
                <option value="structured_interpretation">structured_interpretation</option>
                <option value="unverified">unverified</option>
              </select>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Category</label>
              <input
                value={ingCategory}
                onChange={(e) => setIngCategory(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Lesson URL (optional)</label>
              <input
                value={ingUrl}
                onChange={(e) => setIngUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-gutter-xs">
              <div>
                <label className="block font-label text-label-sm mb-1">Start Timestamp</label>
                <input
                  value={ingStart}
                  onChange={(e) => setIngStart(e.target.value)}
                  placeholder="00:12:30"
                  className="w-full px-2 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                />
              </div>
              <div>
                <label className="block font-label text-label-sm mb-1">End Timestamp</label>
                <input
                  value={ingEnd}
                  onChange={(e) => setIngEnd(e.target.value)}
                  placeholder="00:18:45"
                  className="w-full px-2 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
                />
              </div>
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Concept Tags (comma-separated)</label>
              <input
                value={ingConcepts}
                onChange={(e) => setIngConcepts(e.target.value)}
                placeholder="FVG, MSS, Liquidity Sweep"
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
            </div>
            <div>
              <label className="block font-label text-label-sm mb-1">Timeframe Tags (comma-separated)</label>
              <input
                value={ingTimeframes}
                onChange={(e) => setIngTimeframes(e.target.value)}
                placeholder="1D, 4H, 15m, 1m"
                className="w-full px-2.5 py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm"
              />
            </div>
          </div>

          <div>
            <label className="block font-label text-label-sm mb-1">Transcript / Study Notes Content</label>
            <textarea
              required
              rows={8}
              value={ingContent}
              onChange={(e) => setIngContent(e.target.value)}
              placeholder="Paste verified ICT transcript excerpts or structured notes (minimum 20 characters)..."
              className="w-full px-2.5 py-2 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={ingSubmitting || !ingSourceId}
              className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md disabled:opacity-50"
            >
              {ingSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {ingSubmitting ? 'Chunking & Indexing...' : 'Ingest & Index Material'}
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: ICT LEARNING ASSISTANT */}
      {tab === 'assistant' && (
        <div className="flex flex-col gap-gutter-md max-w-4xl">
          {!geminiConfigured && (
            <div className="px-gutter-md py-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container flex flex-wrap items-center justify-between gap-2 font-body text-body-sm">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  Add <strong>GEMINI_API_KEY</strong> to your server environment (Secrets panel or <code>.env</code>) to ask grounded RAG questions.
                </span>
              </div>
              <button type="button" onClick={onNavigateSettings} className="font-label text-label-sm underline">
                Settings
              </button>
            </div>
          )}

          <form
            onSubmit={handleAsk}
            className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-sm"
          >
            <h3 className="font-headline text-headline-md">ICT Learning Assistant (Source-Grounded)</h3>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Answers strictly from approved chunks in your PostgreSQL Knowledge Base and discloses gaps honestly.
            </p>
            <div className="flex flex-col sm:flex-row gap-gutter-sm">
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about an ICT concept (e.g. How does a Market Structure Shift confirm displacement?)"
                className="flex-1 px-3 py-2 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm"
              />
              <button
                type="submit"
                disabled={asking || !geminiConfigured || question.trim().length < 3}
                className="inline-flex items-center justify-center gap-1.5 px-gutter-lg py-2 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-label-md disabled:opacity-50"
              >
                {asking && <Loader2 className="w-4 h-4 animate-spin" />}
                Ask Assistant
              </button>
            </div>
          </form>

          {askError && (
            <div className="px-gutter-md py-gutter-sm rounded border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container font-body text-body-sm">
              {askError}
            </div>
          )}

          {askResult && (
            <div className="p-gutter-lg rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                <span>Model: {askResult.modelId} · Mode: {askResult.retrievalMode}</span>
                <span>Est. Cost: ${askResult.costUsd.toFixed(6)}</span>
              </div>

              {!askResult.result.has_sufficient_sources && (
                <div className="p-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container/30 dark:bg-dark-warning-container/30 font-body text-body-sm">
                  <strong>Insufficient approved sources: </strong>
                  {askResult.result.missing_coverage || 'Ingest and approve more relevant ICT source material.'}
                </div>
              )}

              <p className="font-body text-body-md whitespace-pre-wrap">{askResult.result.answer}</p>

              {askResult.result.citations.length > 0 && (
                <div className="border-t border-light-outline-variant dark:border-dark-outline-variant pt-gutter-sm">
                  <div className="font-label text-label-md mb-1">Citations</div>
                  <ul className="space-y-1 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    {askResult.result.citations.map((c, i) => (
                      <li key={i}>
                        <strong className="font-mono">{c.source_ref}</strong> [{c.knowledge_label}]: {c.quote_or_summary}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </main>
  );
}
