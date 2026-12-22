import { useState, useRef, useEffect, useCallback } from 'react';
import {
  Sparkles,
  X,
  Plus,
  ArrowUp,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Wrench,
  History,
  Trash2,
  Paperclip,
  FileText,
  Image as ImageIcon,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AssistantAttachmentPayload,
  AssistantMessageRecord,
  AssistantThread,
  ExecutedToolAction,
  PendingToolConfirmation,
  RouteId,
} from '../types';

interface MessageItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actions?: ExecutedToolAction[];
  pendingConfirmations?: PendingToolConfirmation[];
  attachmentsMeta?: Array<{ fileName: string; kind: 'image' | 'text'; mimeType: string }>;
  retries?: number;
  error?: boolean;
}

interface AssistantSidebarProps {
  open: boolean;
  onClose: () => void;
  activeRoute: RouteId;
  geminiConfigured: boolean;
  onNavigate: (route: RouteId) => void;
  onDataMutated: (domains: string[]) => void;
}

const SUGGESTIONS = [
  'Show my trading performance summary',
  'List my sources in the Source Approval Registry',
  'Log a note: Only enter after a liquidity sweep and displacement MSS.',
  'Log a LONG NQ trade taken entry 21000 stop 20980 exit 21040 1 contract',
];

const CONFIRM_PREF_KEY = 'ict_assistant_confirm_writes';
const ALLOWED_TEXT_EXT = ['.txt', '.md', '.srt', '.vtt', '.csv'];
const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'];

export function AssistantSidebar({
  open,
  onClose,
  activeRoute,
  geminiConfigured,
  onNavigate,
  onDataMutated,
}: AssistantSidebarProps) {
  const [threads, setThreads] = useState<AssistantThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [showThreads, setShowThreads] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<AssistantAttachmentPayload[]>([]);

  const [confirmWrites, setConfirmWrites] = useState<boolean>(() => {
    try {
      return localStorage.getItem(CONFIRM_PREF_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadThreads = useCallback(async () => {
    try {
      const list = await apiFetch<AssistantThread[]>('/api/assistant/threads');
      setThreads(list);
    } catch {
      // Ignore silently on mount if DB temporarily unreachable
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadThreads();
    }
  }, [open, loadThreads]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  const toggleConfirmWrites = () => {
    setConfirmWrites((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(CONFIRM_PREF_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const selectThread = async (threadId: string) => {
    setAttachError(null);
    try {
      const res = await apiFetch<{
        thread: AssistantThread;
        messages: AssistantMessageRecord[];
      }>(`/api/assistant/threads/${threadId}`);
      setActiveThreadId(res.thread.thread_id);
      setMessages(
        res.messages.map((m) => ({
          id: m.message_id,
          role: m.role,
          text: m.content,
          actions: Array.isArray(m.actions_json) ? m.actions_json : undefined,
          attachmentsMeta: Array.isArray(m.attachment_meta_json)
            ? m.attachment_meta_json
            : undefined,
        }))
      );
      setShowThreads(false);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Unable to load conversation.');
    }
  };

  const handleNewChat = () => {
    setActiveThreadId(null);
    setMessages([]);
    setAttachments([]);
    setAttachError(null);
    setShowThreads(false);
  };

  const handleDeleteThread = async (threadId: string) => {
    try {
      await apiFetch(`/api/assistant/threads/${threadId}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      if (activeThreadId === threadId) {
        handleNewChat();
      }
      await loadThreads();
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Could not delete conversation.');
    }
  };

  const addFiles = async (fileList: FileList | File[]) => {
    setAttachError(null);
    const files = Array.from(fileList);
    const next: AssistantAttachmentPayload[] = [];
    for (const file of files) {
      if (attachments.length + next.length >= 4) {
        setAttachError('Maximum 4 attachments per message.');
        break;
      }
      const lower = file.name.toLowerCase();
      if (ALLOWED_IMAGE_MIME.includes(file.type)) {
        if (file.size > 4 * 1024 * 1024) {
          setAttachError(`Image "${file.name}" exceeds 4 MB limit.`);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Failed to read image file.'));
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
        next.push({
          kind: 'image',
          fileName: file.name,
          mimeType: file.type,
          data: base64,
        });
      } else if (ALLOWED_TEXT_EXT.some((ext) => lower.endsWith(ext))) {
        const text = await file.text();
        if (text.length > 120_000) {
          setAttachError(`File "${file.name}" exceeds 120,000 characters.`);
          continue;
        }
        next.push({
          kind: 'text',
          fileName: file.name,
          mimeType: file.type || 'text/plain',
          data: text,
        });
      } else {
        setAttachError(
          `Unsupported file "${file.name}". Use PNG, JPEG, WebP, .txt, .md, .srt, .vtt, or .csv.`
        );
      }
    }
    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next]);
    }
  };

  const handleConfirmPending = async (msgId: string, pending: PendingToolConfirmation) => {
    setConfirmingId(pending.id);
    try {
      const outcome = await apiFetch<{
        action: ExecutedToolAction;
        mutatedDomains: string[];
        navigateTo: string | null;
      }>('/api/assistant/confirm-action', {
        method: 'POST',
        body: JSON.stringify({
          threadId: activeThreadId ?? undefined,
          name: pending.name,
          args: pending.args,
        }),
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                actions: [...(m.actions ?? []), outcome.action],
                pendingConfirmations: (m.pendingConfirmations ?? []).filter(
                  (p) => p.id !== pending.id
                ),
              }
            : m
        )
      );
      if (outcome.mutatedDomains?.length) {
        onDataMutated(outcome.mutatedDomains);
      }
      if (outcome.navigateTo) {
        onNavigate(outcome.navigateTo as RouteId);
      }
      void loadThreads();
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : 'Failed to execute confirmed action.');
    } finally {
      setConfirmingId(null);
    }
  };

  const handleCancelPending = (msgId: string, pendingId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              pendingConfirmations: (m.pendingConfirmations ?? []).filter(
                (p) => p.id !== pendingId
              ),
            }
          : m
      )
    );
  };

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if ((!text && attachments.length === 0) || loading) return;

    const finalPrompt = text || 'Analyze or log the attached file(s) using ICT rules.';
    const currentAttachments = [...attachments];

    const userMsg: MessageItem = {
      id: `${Date.now()}-u`,
      role: 'user',
      text: finalPrompt,
      attachmentsMeta: currentAttachments.map((a) => ({
        fileName: a.fileName,
        kind: a.kind,
        mimeType: a.mimeType,
      })),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setAttachments([]);
    setAttachError(null);
    setLoading(true);

    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }

    try {
      const res = await apiFetch<{
        threadId: string;
        reply: string;
        actions: ExecutedToolAction[];
        pendingConfirmations?: PendingToolConfirmation[];
        mutatedDomains: string[];
        navigateTo: string | null;
        modelId: string;
        costUsd: number;
        retries?: number;
      }>('/api/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({
          threadId: activeThreadId ?? undefined,
          messages: nextHistory
            .filter((m) => !m.error)
            .map((m) => ({ role: m.role, text: m.text })),
          activeRoute,
          confirmWriteActions: confirmWrites,
          attachments: currentAttachments,
        }),
      });

      if (res.threadId) {
        setActiveThreadId(res.threadId);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: 'assistant',
          text: res.reply,
          actions: res.actions,
          pendingConfirmations: res.pendingConfirmations,
          retries: res.retries,
        },
      ]);

      if (res.mutatedDomains && res.mutatedDomains.length > 0) {
        onDataMutated(res.mutatedDomains);
      }
      if (res.navigateTo) {
        onNavigate(res.navigateTo as RouteId);
      }
      void loadThreads();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-e`,
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Unable to reach assistant.',
          error: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage(input);
    }
  };

  const handleTextareaChange = (val: string) => {
    setInput(val);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(140, textareaRef.current.scrollHeight)}px`;
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        onClick={onClose}
        className="fixed inset-0 z-30 bg-light-background/80 dark:bg-dark-background/80 backdrop-blur-[1px] lg:hidden"
        aria-hidden="true"
      />

      <aside
        aria-label="AI Assistant"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files?.length) {
            void addFiles(e.dataTransfer.files);
          }
        }}
        className={`fixed lg:sticky top-0 right-0 z-40 h-screen w-[92vw] max-w-[400px] lg:w-[390px] xl:w-[420px] shrink-0 flex flex-col border-l bg-light-surface dark:bg-dark-surface ${
          dragging
            ? 'border-light-primary dark:border-dark-primary'
            : 'border-light-outline-variant dark:border-dark-outline-variant'
        }`}
      >
        {/* Header */}
        <div className="h-[56px] px-gutter-md flex items-center justify-between border-b border-light-outline-variant dark:border-dark-outline-variant shrink-0">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <span className="w-7 h-7 rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-light-on-surface dark:text-dark-on-surface" />
            </span>
            <div className="min-w-0">
              <div className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface leading-tight truncate">
                Workspace Assistant
              </div>
              <div className="font-body text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                Persistent history · files &amp; charts
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setShowThreads((v) => !v)}
              title="Conversation history"
              aria-label="Conversation history"
              className={`p-1.5 rounded ${
                showThreads
                  ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                  : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
              }`}
            >
              <History className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleNewChat}
              title="New conversation"
              aria-label="New conversation"
              className="p-1.5 rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close assistant"
              aria-label="Close assistant"
              className="p-1.5 rounded text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container hover:text-light-on-surface dark:hover:text-dark-on-surface"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Confirm before write toggle bar */}
        <div className="px-gutter-md py-1.5 border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low/60 dark:bg-dark-surface-container-low/60 flex items-center justify-between gap-2 shrink-0">
          <label className="inline-flex items-center gap-1.5 cursor-pointer font-label text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant select-none">
            <input
              type="checkbox"
              checked={confirmWrites}
              onChange={toggleConfirmWrites}
              className="rounded border-light-outline-variant dark:border-dark-outline-variant"
            />
            <ShieldCheck className="w-3.5 h-3.5" />
            Confirm before database writes
          </label>
          <span className="font-mono text-[10px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
            {activeThreadId ? 'Saved' : 'New'}
          </span>
        </div>

        {/* Saved Threads Drawer */}
        {showThreads && (
          <div className="max-h-[240px] overflow-y-auto border-b border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low p-gutter-sm space-y-1 shrink-0">
            <div className="px-1.5 pb-1 flex items-center justify-between">
              <span className="font-label text-[11px] uppercase tracking-wider text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Saved Conversations ({threads.length})
              </span>
              <button
                type="button"
                onClick={handleNewChat}
                className="font-label text-[11px] underline text-light-on-surface dark:text-dark-on-surface"
              >
                New
              </button>
            </div>
            {threads.length === 0 ? (
              <div className="px-2 py-3 text-center font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No saved conversations yet.
              </div>
            ) : (
              threads.map((t) => (
                <div
                  key={t.thread_id}
                  className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded ${
                    activeThreadId === t.thread_id
                      ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high'
                      : 'hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void selectThread(t.thread_id)}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="font-body text-[12px] text-light-on-surface dark:text-dark-on-surface truncate">
                      {t.title}
                    </div>
                    <div className="font-mono text-[10px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {t.message_count ?? 0} msg · {new Date(t.updated_at).toLocaleDateString()}
                    </div>
                  </button>
                  {confirmDeleteId === t.thread_id ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleDeleteThread(t.thread_id)}
                        className="px-1.5 py-0.5 rounded bg-light-bearish dark:bg-dark-bearish text-white font-label text-[10px]"
                      >
                        Del
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-1.5 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[10px]"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(t.thread_id)}
                      aria-label="Delete conversation"
                      className="p-1 text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-bearish dark:hover:text-dark-bearish shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Missing key notice */}
        {!geminiConfigured && (
          <div className="mx-gutter-md mt-gutter-sm px-gutter-sm py-gutter-xs rounded border border-light-warning dark:border-dark-warning bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container font-body text-[12px] flex items-start gap-1.5 shrink-0">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              Add <strong>GEMINI_API_KEY</strong> in your server environment (Secrets panel or <code>.env</code>) to activate live actions.
            </span>
          </div>
        )}

        {/* Messages Thread */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto px-gutter-md py-gutter-md flex flex-col gap-gutter-md"
        >
          {messages.length === 0 ? (
            <div className="flex-1 flex flex-col justify-center gap-gutter-md py-gutter-lg">
              <div className="space-y-1">
                <div className="w-9 h-9 rounded-full bg-light-surface-container-high dark:bg-dark-surface-container-high flex items-center justify-center mb-2">
                  <Sparkles className="w-5 h-5 text-light-on-surface dark:text-dark-on-surface" />
                </div>
                <h3 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                  How can I help?
                </h3>
                <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Attach a chart screenshot or transcript file, log trades, save verbatim notes, approve sources, or check analytics.
                </p>
              </div>

              <div className="flex flex-col gap-gutter-xs">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void sendMessage(s)}
                    disabled={!geminiConfigured}
                    className="text-left px-gutter-md py-gutter-sm rounded-md border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high font-body text-body-sm text-light-on-surface dark:text-dark-on-surface transition-colors disabled:opacity-50"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col gap-1.5 ${
                  msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
              >
                {msg.attachmentsMeta && msg.attachmentsMeta.length > 0 && (
                  <div className="flex flex-wrap justify-end gap-1 max-w-[92%]">
                    {msg.attachmentsMeta.map((am, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-[10px]"
                      >
                        {am.kind === 'image' ? (
                          <ImageIcon className="w-3 h-3" />
                        ) : (
                          <FileText className="w-3 h-3" />
                        )}
                        {am.fileName}
                      </span>
                    ))}
                  </div>
                )}

                <div
                  className={`max-w-[92%] rounded-lg px-gutter-md py-gutter-sm font-body text-body-sm whitespace-pre-wrap leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                      : msg.error
                        ? 'border border-light-bearish dark:border-dark-bearish bg-light-bearish-container dark:bg-dark-bearish-container text-light-on-bearish-container dark:text-dark-on-bearish-container'
                        : 'text-light-on-surface dark:text-dark-on-surface px-1'
                  }`}
                >
                  {msg.text}
                </div>

                {msg.retries && msg.retries > 0 ? (
                  <span className="px-1 font-mono text-[10px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    Completed after {msg.retries} automatic retry attempt(s)
                  </span>
                ) : null}

                {msg.pendingConfirmations && msg.pendingConfirmations.length > 0 && (
                  <div className="w-full flex flex-col gap-1.5">
                    {msg.pendingConfirmations.map((pc) => (
                      <div
                        key={pc.id}
                        className="p-gutter-sm rounded border border-light-warning dark:border-dark-warning bg-light-warning-container/40 dark:bg-dark-warning-container/40 space-y-2"
                      >
                        <div className="font-label text-[11px] text-light-on-surface dark:text-dark-on-surface">
                          Confirm database action: <span className="font-mono">{pc.name}</span>
                        </div>
                        <div className="font-body text-[12px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
                          {pc.preview}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={confirmingId === pc.id}
                            onClick={() => void handleConfirmPending(msg.id, pc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary font-label text-[11px] disabled:opacity-50"
                          >
                            {confirmingId === pc.id && <Loader2 className="w-3 h-3 animate-spin" />}
                            Confirm &amp; Run
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCancelPending(msg.id, pc.id)}
                            className="px-2.5 py-1 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-[11px]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {msg.actions && msg.actions.length > 0 && (
                  <div className="w-full flex flex-col gap-1">
                    {msg.actions.map((act, idx) => (
                      <div
                        key={idx}
                        className={`px-gutter-sm py-1.5 rounded border font-mono text-[11px] flex items-start gap-1.5 ${
                          act.ok
                            ? 'border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface-variant dark:text-dark-on-surface-variant'
                            : 'border-light-bearish/40 dark:border-dark-bearish/40 bg-light-bearish-container/30 dark:bg-dark-bearish-container/30 text-light-bearish dark:text-dark-bearish'
                        }`}
                      >
                        {act.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-light-bullish dark:text-dark-bullish shrink-0 mt-0.5" />
                        ) : (
                          <Wrench className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                          <span className="font-semibold text-light-on-surface dark:text-dark-on-surface">
                            {act.name}
                          </span>
                          <span className="block font-body text-[11px]">{act.summary}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}

          {loading && (
            <div className="flex items-center gap-2 px-1 font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Working on your request...</span>
            </div>
          )}
        </div>

        {/* Bottom Docked Composer */}
        <form
          onSubmit={handleSubmit}
          className="p-gutter-md border-t border-light-outline-variant dark:border-dark-outline-variant shrink-0 space-y-2"
        >
          {attachError && (
            <div className="px-2 py-1 rounded border border-light-bearish/50 dark:border-dark-bearish/50 bg-light-bearish-container/40 dark:bg-dark-bearish-container/40 font-body text-[11px] text-light-bearish dark:text-dark-bearish">
              {attachError}
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {attachments.map((att, idx) => (
                <span
                  key={`${att.fileName}-${idx}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-[11px]"
                >
                  {att.kind === 'image' ? (
                    <ImageIcon className="w-3 h-3 shrink-0" />
                  ) : (
                    <FileText className="w-3 h-3 shrink-0" />
                  )}
                  <span className="max-w-[140px] truncate">{att.fileName}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${att.fileName}`}
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="hover:text-light-bearish dark:hover:text-dark-bearish"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="rounded-xl border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low px-gutter-sm py-gutter-xs flex items-end gap-gutter-xs focus-within:ring-2 focus-within:ring-light-outline dark:focus-within:ring-dark-outline">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,.txt,.md,.srt,.vtt,.csv"
              className="sr-only"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void addFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Attach chart image or transcript/CSV file"
              aria-label="Attach file"
              className="w-8 h-8 rounded-full flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high shrink-0"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => handleTextareaChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask, drop chart/transcript, or command..."
              className="flex-1 bg-transparent resize-none py-1.5 px-1 font-body text-body-sm text-light-on-surface dark:text-dark-on-surface placeholder:text-light-on-surface-variant dark:placeholder:text-dark-on-surface-variant focus:outline-none max-h-[140px]"
            />
            <button
              type="submit"
              disabled={(!input.trim() && attachments.length === 0) || loading || !geminiConfigured}
              aria-label="Send message"
              className="w-8 h-8 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary flex items-center justify-center shrink-0 disabled:opacity-35 transition-opacity"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          </div>
          <div className="px-1 font-body text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Drop images (PNG/JPG/WebP) or transcripts (.txt/.md/.srt/.vtt/.csv)
          </div>
        </form>
      </aside>
    </>
  );
}
