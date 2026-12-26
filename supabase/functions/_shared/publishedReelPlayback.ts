import { admin } from './mediaAuth.ts';
import {
  PUBLICATION_DRAFT_VIDEO_STREAM_MAX_DURATION_SECONDS,
  PUBLICATION_DRAFT_VIDEO_STREAM_PURPOSE, createPrivateStreamPlaybackGrant,
} from './premiumStreamSecurity.ts';
import { isUuid, streamCustomerCode } from './stream.ts';

type PublishedReelReceipt = { post_id:string; asset_id:string; owner_id:string };

export class PublishedReelPlaybackError extends Error {
  constructor(public readonly code:string, public readonly status:number) {
    super(code);
  }
}
function notFound():never { throw new PublishedReelPlaybackError('published_reel_not_found',404); }
function unavailable():never { throw new PublishedReelPlaybackError('published_reel_unavailable',503); }

function parseReceipt(raw:unknown,postId:string):PublishedReelReceipt {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)) notFound();
  const row=raw as Record<string,unknown>;
  if(Object.keys(row).sort().join(',')!=='asset_id,owner_id,post_id'
    ||row.post_id!==postId||typeof row.asset_id!=='string'||!isUuid(row.asset_id)
    ||typeof row.owner_id!=='string'||!isUuid(row.owner_id)) notFound();
  return {post_id:postId,asset_id:row.asset_id,owner_id:row.owner_id};
}

/** The caller MUST be the authenticated viewer or an independent anon client.
 * The service role is used only to read private provider identity for the
 * committed, visible video receipt; it never resolves visibility. */
export async function getPublishedReelPlaybackGrant(caller:ReturnType<typeof admin>,videoId:string) {
  if(!isUuid(videoId)) notFound();
  async function readReceipt() {
    const {data,error}=await caller.rpc('get_published_reel_playback_v1',{p_video_id:videoId});
    if(error) unavailable();
    return parseReceipt(data,videoId);
  }
  const receipt=await readReceipt();
  const db=admin();
  const {data:asset,error}=await db.from('video_assets')
    .select('id,owner_id,provider,purpose,visibility,status,deleted_at,cloudflare_uid,hls_url,dash_url,thumbnail_url,provider_metadata,duration_seconds')
    .eq('id',receipt.asset_id).eq('owner_id',receipt.owner_id).maybeSingle();
  if(error) unavailable();
  if(!asset||asset.id!==receipt.asset_id||asset.owner_id!==receipt.owner_id
    ||asset.provider!=='cloudflare_stream'||asset.purpose!==PUBLICATION_DRAFT_VIDEO_STREAM_PURPOSE
    ||asset.visibility!=='private'||asset.status!=='ready'||asset.deleted_at!==null
    ||asset.hls_url!==null||asset.dash_url!==null||asset.thumbnail_url!==null
    ||asset.provider_metadata?.require_signed_urls!==true
    ||typeof asset.cloudflare_uid!=='string'||!/^[A-Za-z0-9_-]{8,256}$/.test(asset.cloudflare_uid)
    ||typeof asset.duration_seconds!=='number'||!Number.isFinite(asset.duration_seconds)
    ||asset.duration_seconds<=0||asset.duration_seconds>PUBLICATION_DRAFT_VIDEO_STREAM_MAX_DURATION_SECONDS) notFound();

  // A visibility change while resolving private provider metadata must
  // produce a deny, never a grant from the obsolete receipt.
  const checked=await readReceipt();
  if(checked.asset_id!==receipt.asset_id||checked.owner_id!==receipt.owner_id) notFound();
  const grant=await createPrivateStreamPlaybackGrant({
    cloudflareUid:asset.cloudflare_uid,customerCode:streamCustomerCode(),
  });
  return {postId:receipt.post_id,...grant};
}

export function publishedReelError(error:unknown) {
  if(error instanceof PublishedReelPlaybackError) return {code:error.code,status:error.status};
  return {code:'published_reel_unavailable',status:503};
}
