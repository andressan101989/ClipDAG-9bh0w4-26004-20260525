/* eslint-disable import/no-unresolved */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.106.1';
import { corsHeaders } from '../_shared/cors.ts';
import { getPublishedReelPlaybackGrant,publishedReelError } from '../_shared/publishedReelPlayback.ts';

const headers={
  ...corsHeaders,
  'Access-Control-Allow-Methods':'GET, HEAD, OPTIONS',
  'Cache-Control':'private, no-store, max-age=0',
  'Pragma':'no-cache',
  'Expires':'0',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
};
const pathPattern=/^\/(?:functions\/v1\/)?get-published-reel-playback\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(manifest\.m3u8|thumbnail\.jpg)$/;

function denied(code:string,status:number,method:string):Response {
  return new Response(method==='HEAD'?null:JSON.stringify({error:code}),{
    status,headers:{...headers,'Content-Type':'application/json'},
  });
}

/** Public, stable media locators are permitted only for canonically
 * anonymous-visible COMMITTED Reel receipts. Ignore credentials from the
 * request; authentication-specific viewing uses get-stream-playback. */
Deno.serve(async(req)=>{
  const url=new URL(req.url);
  const path=pathPattern.exec(url.pathname);
  if(!path||url.search||url.hash) return denied('published_reel_not_found',404,req.method);
  if(req.method==='OPTIONS') return new Response(null,{status:204,headers});
  if(req.method!=='GET'&&req.method!=='HEAD') return denied('method_not_allowed',405,req.method);

  try {
    const projectUrl=Deno.env.get('SUPABASE_URL');
    const anonKey=Deno.env.get('SUPABASE_ANON_KEY');
    if(!projectUrl||!anonKey) return denied('published_reel_unavailable',503,req.method);
    const anon=createClient(projectUrl,anonKey,{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    });
    const grant=await getPublishedReelPlaybackGrant(anon,path[1]);
    const location=path[2]==='manifest.m3u8'?grant.hlsUrl:grant.thumbnailUrl;
    return new Response(null,{status:307,headers:{...headers,Location:location}});
  } catch(error) {
    const safe=publishedReelError(error);
    return denied(safe.code,safe.status,req.method);
  }
});
