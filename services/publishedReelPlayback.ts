import { getSupabaseClient } from '@/template';

const locatorPath=/^\/functions\/v1\/get-published-reel-playback\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/manifest\.m3u8$/;
const hostPattern=/^customer-[a-z0-9]{3,128}\.cloudflarestream\.com$/i;
const tokenPattern=/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export type PublishedReelGrant = { postId:string; hlsUrl:string; dashUrl:string; thumbnailUrl:string; expiresAt:string };

export class PublishedReelPlaybackTransientError extends Error {
  constructor() { super('published_reel_temporarily_unavailable'); }
}

/** Distinguish a scheduled media locator from the existing public Stream and
 * legacy URLs. Malformed locators must not fall back to a direct request. */
export function isPublishedReelLocatorPath(value:unknown):boolean {
  if(typeof value!=='string') return false;
  try {
    return locatorPath.test(new URL(value).pathname);
  } catch { return false; }
}

export function isPublishedReelLocator(value:unknown,postId:string,projectUrl=process.env.EXPO_PUBLIC_SUPABASE_URL):boolean {
  if(typeof value!=='string'||!projectUrl) return false;
  try {
    const url=new URL(value);
    const project=new URL(projectUrl);
    const match=locatorPath.exec(url.pathname);
    return url.protocol==='https:'&&project.protocol==='https:'&&url.origin===project.origin
      &&!url.username&&!url.password&&!url.search&&!url.hash&&match?.[1]===postId;
  } catch { return false; }
}

function signedUrl(value:unknown,suffix:string):URL|null {
  if(typeof value!=='string') return null;
  try {
    const url=new URL(value);
    if(url.protocol!=='https:'||!hostPattern.test(url.hostname)||url.username||url.password
      ||url.port||url.search||url.hash||!url.pathname.endsWith(suffix)) return null;
    return tokenPattern.test(url.pathname.slice(1,-suffix.length))?url:null;
  } catch { return null; }
}

export function parsePublishedReelGrant(raw:unknown,postId:string,now=Date.now()):PublishedReelGrant {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)) throw new Error('invalid_published_reel_playback');
  const value=raw as Record<string,unknown>;
  const hls=signedUrl(value.hlsUrl,'/manifest/video.m3u8');
  const dash=signedUrl(value.dashUrl,'/manifest/video.mpd');
  const thumbnail=signedUrl(value.thumbnailUrl,'/thumbnails/thumbnail.jpg');
  const expiresAt=typeof value.expiresAt==='string'?Date.parse(value.expiresAt):NaN;
  if(Object.keys(value).sort().join(',')!=='dashUrl,expiresAt,hlsUrl,postId,thumbnailUrl'
    ||value.postId!==postId||!hls||!dash||!thumbnail||dash.origin!==hls.origin||thumbnail.origin!==hls.origin
    ||dash.pathname.split('/')[1]!==hls.pathname.split('/')[1]||thumbnail.pathname.split('/')[1]!==hls.pathname.split('/')[1]
    ||!Number.isFinite(expiresAt)||expiresAt<=now||expiresAt>now+315_000) throw new Error('invalid_published_reel_playback');
  return {postId,hlsUrl:hls.toString(),dashUrl:dash.toString(),thumbnailUrl:thumbnail.toString(),expiresAt:String(value.expiresAt)};
}

/** No persisted raw provider ID or grant: request authorization for the
 * exact public.videos row with the actual viewing account. */
export async function getPublishedReelPlayback(postId:string,viewerId:string):Promise<PublishedReelGrant> {
  const client=getSupabaseClient();
  async function verifyViewer() {
    const {data,error}=await client.auth.getSession();
    if(error||!viewerId||data.session?.user.id!==viewerId) throw new Error('published_reel_viewer_changed');
  }
  await verifyViewer();
  const {data,error}=await client.functions.invoke('get-stream-playback',{body:{post_id:postId}});
  // A transient response is retryable only while this is still the same viewer.
  await verifyViewer();
  if(error) {
    const candidate=error as { name?:string; context?:{status?:number} };
    const status=candidate.context?.status;
    if(candidate.name==='FunctionsFetchError'
      || ((candidate.name==='FunctionsHttpError'||candidate.name==='FunctionsRelayError')
        && typeof status==='number'&&(status===408||status===429||(status>=500&&status<=599)))) {
      throw new PublishedReelPlaybackTransientError();
    }
    throw new Error('published_reel_unavailable');
  }
  if(data?.success!==true) throw new Error('published_reel_unavailable');
  return parsePublishedReelGrant(data.data,postId);
}
