export interface PublicationRpcResult {
  data: unknown;
  error: unknown;
}
export interface PublicationRpcRequest extends PromiseLike<PublicationRpcResult> {
  abortSignal(signal: AbortSignal): PromiseLike<PublicationRpcResult>;
}
export interface PublicationRpcClient {
  rpc(name: string, args: Record<string, unknown>): PublicationRpcRequest;
}

export type PublicationDraftKind = 'photo' | 'carousel' | 'reel';
export type PublicationDraftVideoStatus = 'pending' | 'uploading' | 'processing' | 'ready' | 'failed' | 'delete_pending' | 'deleted';
export type PublicationDraftState = 'draft' | 'published' | 'deleted';
export type PublicationDraftComposition = Record<string, unknown>;

export interface PublicationDraft {
  id: string;
  clientRequestId: string;
  kind: PublicationDraftKind;
  caption: string;
  music: string;
  composition: PublicationDraftComposition;
  state: PublicationDraftState;
  revision: number;
  assetIds: string[];
  videoStatus?: PublicationDraftVideoStatus | null;
  videoErrorCode?: string | null;
  videoGeneration?: number | null;
  publishedPostId: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  deletedAt: string | null;
}

export interface PublicationDraftPage {
  items: PublicationDraft[];
  nextCursor: { updatedAt: string; id: string } | null;
}

export interface PublicationDraftContent {
  kind: PublicationDraftKind;
  caption: string;
  music?: string;
  composition?: PublicationDraftComposition;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_COMPOSITION_BYTES = 65_536;
const REEL_DRAFT_VIDEO_STATUSES = new Set<PublicationDraftVideoStatus>(['pending','uploading','processing','ready','failed','delete_pending','deleted']);

export function requireDraftUuid(value: string, field: string): string {
  if (!UUID_PATTERN.test(value)) throw new Error(`invalid_${field}`);
  return value;
}

function normalizeComposition(value: PublicationDraftComposition | undefined): PublicationDraftComposition {
  const composition = value ?? {};
  if (!composition || Array.isArray(composition) || typeof composition !== 'object') {
    throw new Error('invalid_draft_composition');
  }
  const encoded = JSON.stringify(composition);
  if (new TextEncoder().encode(encoded).byteLength > MAX_COMPOSITION_BYTES) {
    throw new Error('draft_composition_too_large');
  }
  if (/(?:file|content|ph|blob|data):|https?:\/\/|bucket_name|object_key|signed_url|public_url/i.test(encoded)) {
    throw new Error('draft_composition_contains_media_location');
  }
  return composition;
}

function requireAssetSet(kind: PublicationDraftKind, assetIds: string[]): string[] {
  const expected = kind === 'photo'
    ? assetIds.length === 1
    : kind === 'carousel' ? assetIds.length >= 2 && assetIds.length <= 10 : kind === 'reel' && assetIds.length <= 1;
  if (!expected || new Set(assetIds).size !== assetIds.length) {
    throw new Error('invalid_draft_asset_set');
  }
  return assetIds.map((id) => requireDraftUuid(id, 'asset_id'));
}

function parseDraft(value: unknown): PublicationDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_draft_response');
  const row = value as Record<string, unknown>;
  const kind = row.kind;
  const state = row.state;
  if (kind !== 'photo' && kind !== 'carousel' && kind !== 'reel') throw new Error('invalid_draft_kind');
  if (state !== 'draft' && state !== 'published' && state !== 'deleted') throw new Error('invalid_draft_state');
  const assetIds = Array.isArray(row.asset_ids) ? row.asset_ids : [];
  const revision = Number(row.revision);
  const videoStatus = row.video_status == null ? null : String(row.video_status) as PublicationDraftVideoStatus;
  const videoGeneration = row.video_generation == null ? null : Number(row.video_generation);
  if (videoStatus !== null && !REEL_DRAFT_VIDEO_STATUSES.has(videoStatus)) throw new Error('invalid_draft_video_status');
  if (videoGeneration !== null && (!Number.isSafeInteger(videoGeneration) || videoGeneration < 1)) throw new Error('invalid_draft_video_generation');
  if (kind !== 'reel' && (videoStatus !== null || row.video_error_code != null || videoGeneration !== null)) throw new Error('invalid_draft_video_projection');
  const videoProjection = kind === 'reel' || ['video_status', 'video_error_code', 'video_generation'].some(field => Object.hasOwn(row, field))
    ? { videoStatus, videoErrorCode: row.video_error_code == null ? null : String(row.video_error_code).slice(0,120), videoGeneration }
    : {};
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('invalid_draft_revision');
  return {
    id: requireDraftUuid(String(row.id ?? ''), 'draft_id'),
    clientRequestId: requireDraftUuid(String(row.client_request_id ?? ''), 'client_request_id'),
    kind,
    caption: String(row.caption ?? ''),
    music: String(row.music ?? 'Sin musica'),
    composition: normalizeComposition((row.composition ?? {}) as PublicationDraftComposition),
    state,
    revision,
    assetIds: assetIds.map((id) => requireDraftUuid(String(id), 'asset_id')),
    ...videoProjection,
    publishedPostId: row.published_post_id == null ? null : requireDraftUuid(String(row.published_post_id), 'post_id'),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
    publishedAt: row.published_at == null ? null : String(row.published_at),
    deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
  };
}

export function createPublicationDraftRpcService(supabase: PublicationRpcClient, includeReels = false) {
  async function rpcDraft(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<PublicationDraft> {
    signal?.throwIfAborted();
    const request = supabase.rpc(name, args);
    const { data, error } = await (signal ? request.abortSignal(signal) : request);
    signal?.throwIfAborted();
    if (error) throw error;
    return parseDraft(data);
  }

  async function createPublicationDraft(input: PublicationDraftContent & {
    clientRequestId: string;
    assetIds: string[];
  }): Promise<PublicationDraft> {
    const assetIds = requireAssetSet(input.kind, input.assetIds);
    return rpcDraft('create_my_publication_draft_v1', {
      p_client_request_id: requireDraftUuid(input.clientRequestId, 'client_request_id'),
      p_kind: input.kind,
      p_caption: input.caption,
      p_music: input.music ?? 'Sin musica',
      p_composition: normalizeComposition(input.composition),
      p_asset_ids: assetIds,
    });
  }

  async function createEmptyReelDraft(input: Omit<PublicationDraftContent, 'kind'> & { clientRequestId: string; signal?: AbortSignal }): Promise<PublicationDraft> {
    return rpcDraft('create_my_publication_draft_v1', {
      p_client_request_id: requireDraftUuid(input.clientRequestId, 'client_request_id'),
      p_kind: 'reel',
      p_caption: input.caption,
      p_music: input.music ?? 'Sin musica',
      p_composition: normalizeComposition(input.composition),
      p_asset_ids: [],
    }, input.signal);
  }

  async function getPublicationDraft(draftId: string, signal?: AbortSignal): Promise<PublicationDraft> {
    return rpcDraft('get_my_publication_draft_v1', { p_draft_id: requireDraftUuid(draftId, 'draft_id') }, signal);
  }

  async function listPublicationDrafts(input: {
    limit?: number;
    cursor?: { updatedAt: string; id: string } | null;
    signal?: AbortSignal;
  } = {}): Promise<PublicationDraftPage> {
    const limit = Math.max(1, Math.min(input.limit ?? 20, 50));
    input.signal?.throwIfAborted();
    const args = {
      p_limit: limit,
      p_cursor_updated_at: input.cursor?.updatedAt ?? null,
      p_cursor_id: input.cursor ? requireDraftUuid(input.cursor.id, 'cursor_id') : null,
    };
    async function readList(version: 'v1' | 'v2') {
      input.signal?.throwIfAborted();
      const name = version === 'v2' ? 'list_my_publication_drafts_v2' : 'list_my_publication_drafts_v1';
      const request = supabase.rpc(name, args);
      return await (input.signal ? request.abortSignal(input.signal) : request);
    }
    let result = await readList(includeReels ? 'v2' : 'v1');
    if (includeReels && result.error && typeof result.error === 'object' && (result.error as { code?: unknown }).code === 'PGRST202') {
      result = await readList('v1');
    }
    const { data, error } = result;
    input.signal?.throwIfAborted();
    if (error) throw error;
    if (!Array.isArray(data)) throw new Error('invalid_draft_list_response');
    const items = data.map(parseDraft);
    const last = items.at(-1);
    return {
      items,
      nextCursor: items.length === limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async function updatePublicationDraft(input: PublicationDraftContent & {
    draftId: string;
    expectedRevision: number;
    clientMutationId: string;
    assetIds: string[];
  }): Promise<PublicationDraft> {
    return rpcDraft('update_my_publication_draft_v1', {
      p_draft_id: requireDraftUuid(input.draftId, 'draft_id'),
      p_expected_revision: input.expectedRevision,
      p_client_mutation_id: requireDraftUuid(input.clientMutationId, 'client_mutation_id'),
      p_kind: input.kind,
      p_caption: input.caption,
      p_music: input.music ?? 'Sin musica',
      p_composition: normalizeComposition(input.composition),
      p_asset_ids: requireAssetSet(input.kind, input.assetIds),
    });
  }

  async function deletePublicationDraft(input: {
    draftId: string;
    expectedRevision: number;
    clientMutationId: string;
  }): Promise<PublicationDraft> {
    return rpcDraft('delete_my_publication_draft_v1', {
      p_draft_id: requireDraftUuid(input.draftId, 'draft_id'),
      p_expected_revision: input.expectedRevision,
      p_client_mutation_id: requireDraftUuid(input.clientMutationId, 'client_mutation_id'),
    });
  }

  return { createPublicationDraft, createEmptyReelDraft, getPublicationDraft, listPublicationDrafts, updatePublicationDraft, deletePublicationDraft };
}
