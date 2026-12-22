import crypto from 'crypto';
import { getPool } from './db.ts';
import { generateEmbedding1536, type RetrievedChunkRef } from './ai.ts';
import { isGeminiConfigured, type ModelPricing } from './config.ts';

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function chunkText(rawText: string, maxChars = 1100, overlapChars = 180): string[] {
  const cleaned = rawText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      // Flush current buffer first
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      // Split oversized paragraph with overlap
      let start = 0;
      while (start < para.length) {
        const end = Math.min(para.length, start + maxChars);
        chunks.push(para.slice(start, end).trim());
        if (end >= para.length) break;
        start = Math.max(start + 1, end - overlapChars);
      }
      continue;
    }

    if ((current + '\n\n' + para).length > maxChars && current) {
      chunks.push(current.trim());
      const tail = current.slice(Math.max(0, current.length - overlapChars)).trim();
      current = tail ? `${tail}\n\n${para}` : para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}

export async function ingestKnowledgeDocument(params: {
  sourceId: string;
  lessonTitle: string;
  lessonUrl?: string | null;
  playlist?: string | null;
  transcriptReference?: string | null;
  lessonDate?: string | null;
  category?: string | null;
  content: string;
  conceptTags: string[];
  timeframeTags: string[];
  knowledgeLabel: 'source_statement' | 'structured_interpretation' | 'unverified';
  timestampStart?: string | null;
  timestampEnd?: string | null;
  customPricing?: Record<string, ModelPricing>;
}): Promise<{
  lessonId: string;
  chunksCreated: number;
  chunksEmbedded: number;
  approvalStatus: 'pending' | 'approved' | 'rejected';
  embeddingsStatus: 'completed' | 'pending_api_key' | 'partial' | 'error';
  embeddingWarning: string | null;
}> {
  const db = getPool();

  const sourceRes = await db.query(
    'SELECT source_id, approval_status FROM public.approved_sources WHERE source_id = $1',
    [params.sourceId]
  );
  if (sourceRes.rowCount === 0) {
    throw new Error('Selected source does not exist.');
  }
  const approvalStatus = sourceRes.rows[0].approval_status as 'pending' | 'approved' | 'rejected';

  const pieces = chunkText(params.content);
  if (pieces.length === 0) {
    throw new Error('No text content remained after trimming.');
  }

  const client = await db.connect();
  let lessonId = '';
  const insertedChunkIds: Array<{ id: string; content: string }> = [];

  try {
    await client.query('BEGIN');

    const lessonRes = await client.query(
      `INSERT INTO public.lessons
       (source_id, title, lesson_url, playlist, transcript_reference, lesson_date, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING lesson_id`,
      [
        params.sourceId,
        params.lessonTitle,
        params.lessonUrl || null,
        params.playlist || null,
        params.transcriptReference || null,
        params.lessonDate || null,
        JSON.stringify({ category: params.category || 'General' }),
      ]
    );
    lessonId = lessonRes.rows[0].lesson_id as string;

    for (const chunk of pieces) {
      const hash = sha256Hex(chunk);
      const chunkRes = await client.query(
        `INSERT INTO public.knowledge_chunks
         (lesson_id, content, content_sha256, timestamp_start, timestamp_end, concept_tags, timeframe_tags, knowledge_label, approval_status, tsv)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_tsvector('english', $2))
         RETURNING chunk_id`,
        [
          lessonId,
          chunk,
          hash,
          params.timestampStart || null,
          params.timestampEnd || null,
          params.conceptTags,
          params.timeframeTags,
          params.knowledgeLabel,
          approvalStatus,
        ]
      );
      insertedChunkIds.push({ id: chunkRes.rows[0].chunk_id as string, content: chunk });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Generate real 1536-dim embeddings only if GEMINI_API_KEY is configured.
  if (!isGeminiConfigured()) {
    return {
      lessonId,
      chunksCreated: insertedChunkIds.length,
      chunksEmbedded: 0,
      approvalStatus,
      embeddingsStatus: 'pending_api_key',
      embeddingWarning:
        'Material saved and indexed for full-text search. Vector embeddings require GEMINI_API_KEY in your server environment / .env file.',
    };
  }

  let chunksEmbedded = 0;
  let lastError: string | null = null;
  for (const item of insertedChunkIds) {
    try {
      const vec = await generateEmbedding1536(
        item.content,
        'embedding_ingest',
        item.id,
        params.customPricing
      );
      const vecLiteral = `[${vec.join(',')}]`;
      await db.query(
        'UPDATE public.knowledge_chunks SET embedding = $1::vector WHERE chunk_id = $2',
        [vecLiteral, item.id]
      );
      chunksEmbedded += 1;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Embedding generation failed';
    }
  }

  return {
    lessonId,
    chunksCreated: insertedChunkIds.length,
    chunksEmbedded,
    approvalStatus,
    embeddingsStatus:
      chunksEmbedded === insertedChunkIds.length
        ? 'completed'
        : chunksEmbedded > 0
          ? 'partial'
          : 'error',
    embeddingWarning: lastError,
  };
}

export async function embedPendingChunks(
  limit = 20,
  customPricing?: Record<string, ModelPricing>
): Promise<{ embedded: number; failed: number; remaining: number; lastError: string | null }> {
  if (!isGeminiConfigured()) {
    throw new Error(
      'GEMINI_API_KEY is not configured in the server environment. Add it via your hosting Secrets panel or .env file to generate embeddings.'
    );
  }
  const db = getPool();
  const pending = await db.query(
    'SELECT chunk_id, content FROM public.knowledge_chunks WHERE embedding IS NULL ORDER BY created_at ASC LIMIT $1',
    [limit]
  );

  let embedded = 0;
  let failed = 0;
  let lastError: string | null = null;

  for (const row of pending.rows) {
    try {
      const vec = await generateEmbedding1536(
        row.content as string,
        'embedding_ingest',
        row.chunk_id as string,
        customPricing
      );
      await db.query(
        'UPDATE public.knowledge_chunks SET embedding = $1::vector WHERE chunk_id = $2',
        [`[${vec.join(',')}]`, row.chunk_id]
      );
      embedded += 1;
    } catch (err) {
      failed += 1;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  const remRes = await db.query(
    'SELECT COUNT(*)::int AS cnt FROM public.knowledge_chunks WHERE embedding IS NULL'
  );
  return {
    embedded,
    failed,
    remaining: remRes.rows[0]?.cnt ?? 0,
    lastError,
  };
}

export async function retrieveRelevantChunks(
  queryText: string,
  limit = 6,
  customPricing?: Record<string, ModelPricing>
): Promise<{ chunks: RetrievedChunkRef[]; mode: 'vector_hybrid' | 'full_text' | 'recent_approved' }> {
  const db = getPool();
  const trimmed = queryText.trim();

  // Attempt pgvector cosine similarity if GEMINI_API_KEY is configured and embedded chunks exist.
  if (isGeminiConfigured() && trimmed) {
    try {
      const embeddedCheck = await db.query(
        `SELECT 1 FROM public.knowledge_chunks kc
         JOIN public.lessons l ON l.lesson_id = kc.lesson_id
         JOIN public.approved_sources s ON s.source_id = l.source_id
         WHERE kc.approval_status = 'approved'
           AND s.approval_status = 'approved'
           AND kc.embedding IS NOT NULL
         LIMIT 1`
      );
      if ((embeddedCheck.rowCount ?? 0) > 0) {
        const queryVec = await generateEmbedding1536(
          trimmed,
          'embedding_query',
          null,
          customPricing
        );
        const vecLiteral = `[${queryVec.join(',')}]`;
        const res = await db.query(
          `SELECT kc.chunk_id, kc.content, kc.timestamp_start, kc.timestamp_end,
                  kc.knowledge_label, l.title AS lesson_title, l.lesson_url,
                  s.title AS source_title, s.creator,
                  (1 - (kc.embedding <=> $1::vector)) AS score
           FROM public.knowledge_chunks kc
           JOIN public.lessons l ON l.lesson_id = kc.lesson_id
           JOIN public.approved_sources s ON s.source_id = l.source_id
           WHERE kc.approval_status = 'approved'
             AND s.approval_status = 'approved'
             AND kc.embedding IS NOT NULL
           ORDER BY kc.embedding <=> $1::vector ASC
           LIMIT $2`,
          [vecLiteral, limit]
        );
        if ((res.rowCount ?? 0) > 0) {
          return { chunks: res.rows as RetrievedChunkRef[], mode: 'vector_hybrid' };
        }
      }
    } catch (err) {
      console.warn('Vector retrieval fell back to full-text search:', err instanceof Error ? err.message : err);
    }
  }

  // Postgres full-text search fallback over approved chunks only.
  if (trimmed) {
    const fts = await db.query(
      `SELECT kc.chunk_id, kc.content, kc.timestamp_start, kc.timestamp_end,
              kc.knowledge_label, l.title AS lesson_title, l.lesson_url,
              s.title AS source_title, s.creator,
              ts_rank(kc.tsv, plainto_tsquery('english', $1)) AS rank
       FROM public.knowledge_chunks kc
       JOIN public.lessons l ON l.lesson_id = kc.lesson_id
       JOIN public.approved_sources s ON s.source_id = l.source_id
       WHERE kc.approval_status = 'approved'
         AND s.approval_status = 'approved'
         AND kc.tsv @@ plainto_tsquery('english', $1)
       ORDER BY rank DESC
       LIMIT $2`,
      [trimmed, limit]
    );
    if ((fts.rowCount ?? 0) > 0) {
      return { chunks: fts.rows as RetrievedChunkRef[], mode: 'full_text' };
    }
  }

  // Otherwise return most recent approved chunks (honestly labeled) if any exist.
  const recent = await db.query(
    `SELECT kc.chunk_id, kc.content, kc.timestamp_start, kc.timestamp_end,
            kc.knowledge_label, l.title AS lesson_title, l.lesson_url,
            s.title AS source_title, s.creator
     FROM public.knowledge_chunks kc
     JOIN public.lessons l ON l.lesson_id = kc.lesson_id
     JOIN public.approved_sources s ON s.source_id = l.source_id
     WHERE kc.approval_status = 'approved'
       AND s.approval_status = 'approved'
     ORDER BY kc.created_at DESC
     LIMIT $1`,
    [limit]
  );

  return { chunks: recent.rows as RetrievedChunkRef[], mode: 'recent_approved' };
}
