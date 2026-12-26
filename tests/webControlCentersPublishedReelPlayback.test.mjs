import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { prepareSignedReelLiveProviderProof } from '../scripts/prove-web-control-centers-signed-reel-live-provider.mjs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
function execute(path, modules, globals={}) {
  const source=ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const module={exports:{}};
  vm.runInNewContext(source,{module,exports:module.exports,Request,Response,URL,Date,...globals,require(name){
    if(Object.hasOwn(modules,name))return modules[name];
    throw new Error('Unexpected module: '+name);
  }});
  return module.exports;
}
const postId='11111111-1111-4111-8111-111111111111';
const assetId='22222222-2222-4222-8222-222222222222';
const ownerId='33333333-3333-4333-8333-333333333333';
const viewerId='44444444-4444-4444-8444-444444444444';
const project='https://nelyonqaproof.supabase.co';
const path='/functions/v1/get-published-reel-playback/'+postId+'/manifest.m3u8';
const receipt={post_id:postId,asset_id:assetId,owner_id:ownerId};
const asset={
  id:assetId,owner_id:ownerId,provider:'cloudflare_stream',purpose:'publication_draft_video',
  visibility:'private',status:'ready',deleted_at:null,cloudflare_uid:'private-provider-uid',
  hls_url:null,dash_url:null,thumbnail_url:null,provider_metadata:{require_signed_urls:true},duration_seconds:30,
};
const signed='https://customer-abc.cloudflarestream.com/header.claims.signature';
const grant={hlsUrl:signed+'/manifest/video.m3u8',dashUrl:signed+'/manifest/video.mpd',thumbnailUrl:signed+'/thumbnails/thumbnail.jpg',expiresAt:new Date(Date.now()+280_000).toISOString()};
const uuid=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
function authority({first=receipt,second=receipt,row=asset,rpcError=null}={}){
  const calls={receipts:[],reads:[],signs:[]};
  const caller={async rpc(name,args){
    calls.receipts.push({name,args});
    return {data:calls.receipts.length===1?first:second,error:rpcError};
  }};
  const lookup={select(){return lookup;},eq(key,value){calls.reads.push([key,value]);return lookup;},async maybeSingle(){return {data:row,error:null};}};
  const api=execute('supabase/functions/_shared/publishedReelPlayback.ts',{
    './mediaAuth.ts':{admin:()=>({from(name){assert.equal(name,'video_assets');return lookup;}})},
    './premiumStreamSecurity.ts':{
      PUBLICATION_DRAFT_VIDEO_STREAM_MAX_DURATION_SECONDS:60,PUBLICATION_DRAFT_VIDEO_STREAM_PURPOSE:'publication_draft_video',
      async createPrivateStreamPlaybackGrant(input){calls.signs.push(input);return grant;},
    },
    './stream.ts':{isUuid:uuid,streamCustomerCode:()=>'abc'},
  });
  return {calls,caller,api};
}

test('committed Reel uses exact viewer receipt twice before signing the matching private READY asset',async()=>{
  const {calls,caller,api}=authority();
  const result=await api.getPublishedReelPlaybackGrant(caller,postId);
  assert.equal(result.postId,postId);
  assert.equal(result.hlsUrl,grant.hlsUrl);
  assert.equal(calls.receipts.length,2);
  assert.ok(calls.receipts.every(call=>call.name==='get_published_reel_playback_v1'&&call.args.p_video_id===postId));
  assert.deepEqual(calls.reads,[['id',assetId],['owner_id',ownerId]]);
  assert.equal(calls.signs.length,1);
  assert.doesNotMatch(JSON.stringify(result),/private-provider-uid|asset_id|owner_id/);
});

test('absent, malformed or revoked receipt fails before minting a grant',async()=>{
  for(const options of [{first:null},{first:{...receipt,cloudflare_uid:'unexpected'}},{first:{...receipt,post_id:assetId}},{second:null},{rpcError:{message:'private'}}]){
    const {calls,caller,api}=authority(options);
    await assert.rejects(api.getPublishedReelPlaybackGrant(caller,postId));
    assert.equal(calls.signs.length,0);
    if(Object.hasOwn(options,'first')||options.rpcError)assert.equal(calls.reads.length,0);
  }
});

test('unexpected asset owner, purpose, visibility, lifecycle, URLs or provider policy all fail closed',async()=>{
  for(const deviation of [
    {id:ownerId},{owner_id:viewerId},{purpose:'feed_video'},{visibility:'public'},{status:'processing'},
    {provider:'r2'},{deleted_at:'2026-11-08T00:00:00Z'},{hls_url:'https://invalid.test'},
    {provider_metadata:{require_signed_urls:false}},{duration_seconds:61},{cloudflare_uid:''},
  ]){
    const {calls,caller,api}=authority({row:{...asset,...deviation}});
    await assert.rejects(api.getPublishedReelPlaybackGrant(caller,postId));
    assert.equal(calls.signs.length,0);
  }
});

function publicEndpoint({deny=false}={}){
  let handler;
  const calls={clients:[],grants:[]},anon={type:'anon'};
  execute('supabase/functions/get-published-reel-playback/index.ts',{
    'https://esm.sh/@supabase/supabase-js@2.106.1':{createClient(url,key,options){calls.clients.push({url,key,options});return anon;}},
    '../_shared/cors.ts':{corsHeaders:{}},
    '../_shared/publishedReelPlayback.ts':{
      async getPublishedReelPlaybackGrant(caller,id){assert.equal(caller,anon);calls.grants.push(id);if(deny)throw new Error('denied');return {...grant,postId:id};},
      publishedReelError:()=>({code:'published_reel_not_found',status:404}),
    },
  },{Deno:{env:{get:name=>({SUPABASE_URL:project,SUPABASE_ANON_KEY:'test-anon'})[name]},serve(fn){handler=fn;}}});
  return {calls,handler};
}

test('public locator redirects with no-store, never using request bearer identity',async()=>{
  const {calls,handler}=publicEndpoint();
  const response=await handler(new Request(project+path,{headers:{Authorization:'Bearer forged-owner'}}));
  assert.equal(response.status,307);
  assert.equal(response.headers.get('Location'),grant.hlsUrl);
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  assert.equal(calls.clients[0].key,'test-anon');
  assert.equal(calls.clients[0].options.global,undefined);
  assert.deepEqual(calls.grants,[postId]);
  const thumb=await handler(new Request(project+path.replace('manifest.m3u8','thumbnail.jpg'),{method:'HEAD'}));
  assert.equal(thumb.headers.get('Location'),grant.thumbnailUrl);
  assert.equal(await thumb.text(),'');
});

test('public locator forbids unexpected paths, query and writes, and denies missing receipt',async()=>{
  const {calls,handler}=publicEndpoint();
  for(const [url,method,status] of [
    [project+path+'?owner_id='+ownerId,'GET',404],
    [project+path.replace('manifest.m3u8','download.mp4'),'GET',404],
    [project+path,'POST',405],
    [project+path.replace(postId,'private-provider-uid'),'GET',404],
  ]){
    const res=await handler(new Request(url,{method}));
    assert.equal(res.status,status);
    assert.equal(res.headers.get('Location'),null);
  }
  assert.equal(calls.grants.length,0);
  const denied=await publicEndpoint({deny:true}).handler(new Request(project+path));
  assert.equal(denied.status,404);
  assert.equal(denied.headers.get('Location'),null);
});

test('JWT post grant is independent of existing asset, draft, Story and premium requests',async()=>{
  let handler;
  let calls=0;
  const caller={type:'viewer'};
  const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
  execute('supabase/functions/get-stream-playback/index.ts',{
    '../_shared/mediaAuth.ts':{authenticatedClient:()=>caller,authenticatedUser:async()=>({id:viewerId}),admin(){throw new Error('unexpected direct read');},corsHeaders:{},json},
    '../_shared/publishedReelPlayback.ts':{async getPublishedReelPlaybackGrant(client,id){assert.equal(client,caller);assert.equal(id,postId);calls++;return {postId,...grant};},publishedReelError:()=>({code:'not_found',status:404})},
    '../_shared/premiumStreamSecurity.ts':{},
    '../_shared/stream.ts':{isUuid:uuid},
  },{Deno:{serve(fn){handler=fn;}}});
  const post=body=>handler(new Request(project,{method:'POST',body:JSON.stringify(body)}));
  assert.equal((await post(null)).status,400);
  assert.equal((await post([])).status,400);
  assert.equal((await post({post_id:postId,asset_id:assetId})).status,400);
  assert.equal((await post({post_id:postId,admin_review:true})).status,400);
  assert.equal(calls,0);
  const response=await post({post_id:postId});
  assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  assert.equal((await response.json()).data.postId,postId);
  assert.equal(calls,1);
});

test('native marker and returned grant require exact project, row, signed token and viewer',async()=>{
  let currentViewer=viewerId;
  let changeViewer=false;
  const calls=[];
  const client={
    auth:{async getSession(){return {data:{session:{user:{id:currentViewer}}},error:null};}},
    functions:{async invoke(name,input){calls.push({name,input});if(changeViewer)currentViewer=ownerId;return {data:{success:true,data:{postId,...grant}},error:null};}},
  };
  const api=execute('services/publishedReelPlayback.ts',{'@/template':{getSupabaseClient:()=>client}},
    {process:{env:{EXPO_PUBLIC_SUPABASE_URL:project}}});
  assert.equal(api.isPublishedReelLocator(project+path,postId),true);
  assert.equal(api.isPublishedReelLocator('https://other.test'+path,postId),false);
  assert.equal(api.isPublishedReelLocator(project+path,assetId),false);
  assert.equal(api.isPublishedReelLocator(project+path+'?raw=1',postId),false);
  assert.throws(()=>api.parsePublishedReelGrant({postId,...grant,thumbnailUrl:'https://evil.test/thumb.jpg'},postId));
  assert.throws(()=>api.parsePublishedReelGrant({postId,...grant,hlsUrl:grant.hlsUrl.replace('header.claims.signature','rawuid')},postId));
  assert.equal((await api.getPublishedReelPlayback(postId,viewerId)).hlsUrl,grant.hlsUrl);
  changeViewer=true;
  await assert.rejects(api.getPublishedReelPlayback(postId,viewerId));
  assert.equal(calls[0].name,'get-stream-playback');
  assert.equal(calls[0].input.body.post_id,postId);
  const native=read('components/feature/VideoCard.native.tsx');
  assert.match(native,/const videoUrl = publishedReel\.scheduled \? publishedReel\.grant\?\.hlsUrl \?\? '' : originalVideoUrl/);
});

test('scheduled Reel locator is recognized in owner content tabs and profile video badges',()=>{
  const api=execute('services/publishedReelPlayback.ts',{'@/template':{getSupabaseClient:()=>({})}});
  assert.equal(api.isPublishedReelLocatorPath(project+path),true);
  assert.equal(api.isPublishedReelLocatorPath(project+path.replace('/manifest.m3u8','/thumbnail.jpg')),false);
  assert.equal(api.isPublishedReelLocatorPath('https://media.example.com/photo.jpg'),false);
  assert.equal(api.isPublishedReelLocatorPath(null),false);
  const content=read('app/my-content.tsx');
  const profile=read('app/(tabs)/profile.tsx');
  assert.match(content,/const isVideo = !!\(isPublishedReelLocatorPath\(video\.videoUrl\) \|\|/);
  assert.match(content,/return isPublishedReelLocatorPath\(url\) \|\| url\.match/);
  assert.match(content,/const isVid = isPublishedReelLocatorPath\(url\) \|\| url\.match/);
  assert.match(content,/return !isVid \|\| isCarousel/);
  assert.match(profile,/\(isPublishedReelLocatorPath\(video\.videoUrl\) \|\| video\.videoUrl\?\.match/);
});

test('only explicit transport errors are transient and viewer identity must still match',async()=>{
  let currentViewer=viewerId;
  let invocationError;
  let changeViewer=false;
  const client={
    auth:{async getSession(){return {data:{session:{user:{id:currentViewer}}},error:null};}},
    functions:{async invoke(){
      if(changeViewer)currentViewer=ownerId;
      if(invocationError)return {data:null,error:invocationError};
      return {data:{success:true,data:{postId,...grant}},error:null};
    }},
  };
  const api=execute('services/publishedReelPlayback.ts',{'@/template':{getSupabaseClient:()=>client}});
  for(const error of [
    {name:'FunctionsFetchError'},
    {name:'FunctionsHttpError',context:{status:408}},
    {name:'FunctionsHttpError',context:{status:429}},
    {name:'FunctionsHttpError',context:{status:503}},
    {name:'FunctionsRelayError',context:{status:502}},
  ]){
    invocationError=error;
    await assert.rejects(api.getPublishedReelPlayback(postId,viewerId),error=>error instanceof api.PublishedReelPlaybackTransientError);
  }
  for(const error of [
    {name:'FunctionsHttpError',context:{status:401}},
    {name:'FunctionsHttpError',context:{status:403}},
    {name:'FunctionsHttpError',context:{status:404}},
    {name:'FunctionsRelayError',context:{status:403}},
    {name:'UnexpectedError',context:{status:503}},
  ]){
    invocationError=error;
    await assert.rejects(api.getPublishedReelPlayback(postId,viewerId),error=>!(error instanceof api.PublishedReelPlaybackTransientError));
  }
  invocationError={name:'FunctionsFetchError'};
  changeViewer=true;
  await assert.rejects(api.getPublishedReelPlayback(postId,viewerId),error=>
    error.message==='published_reel_viewer_changed'&&!(error instanceof api.PublishedReelPlaybackTransientError));
});

function playbackHook(outcomes) {
  const service=execute('services/publishedReelPlayback.ts',{'@/template':{getSupabaseClient:()=>({})}});
  let time=0,calls=0,bound=null,cleanup;
  let nextTimer=0;
  const timers=new Map();
  const fakeDate=class extends Date { static now(){return time;} };
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const api=execute('components/feature/usePublishedReelMedia.ts',{
    'react':{
      useState(){return [bound,value=>{bound=value;}];},
      useEffect(effect){cleanup=effect();},
    },
    '@/services/publishedReelPlayback':{
      ...service,
      isPublishedReelLocator:()=>true,
      async getPublishedReelPlayback(id,viewer){
        assert.equal(id,postId);assert.equal(viewer,viewerId);
        const outcome=outcomes[calls++];
        if(outcome==='transient')throw new service.PublishedReelPlaybackTransientError();
        if(outcome==='denied')throw new Error('published_reel_unavailable');
        if(typeof outcome==='function')return outcome();
        assert.equal(typeof outcome,'number','unexpected playback request');
        return {postId,...grant,expiresAt:new Date(time+outcome).toISOString()};
      },
    },
  },{
    Date:fakeDate,
    setTimeout(callback,delay){
      const id=++nextTimer;timers.set(id,{at:time+delay,callback});return id;
    },
    clearTimeout(id){timers.delete(id);},
  });
  async function advance(ms){
    const until=time+ms;
    while(true){
      const next=[...timers.entries()].filter(([,timer])=>timer.at<=until)
        .sort(([,a],[,b])=>a.at-b.at)[0];
      if(!next)break;
      const [id,timer]=next;timers.delete(id);time=timer.at;
      timer.callback();await settle();
    }
    time=until;await settle();
  }
  api.usePublishedReelMedia(project+path,postId,viewerId,true);
  return {settle,advance,bound:()=>bound,calls:()=>calls,timers:()=>timers.size,cleanup:()=>cleanup()};
}

test('a transient initial grant failure retries and then plays',async()=>{
  const hook=playbackHook(['transient',60_000]);
  await hook.settle();
  assert.equal(hook.bound(),null);
  assert.equal(hook.calls(),1);
  await hook.advance(1_000);
  assert.equal(hook.calls(),2);
  assert.equal(hook.bound().grant.postId,postId);
  hook.cleanup();assert.equal(hook.timers(),0);
});

test('a transient refresh preserves a valid grant but a subsequent denial clears it',async()=>{
  const hook=playbackHook([40_000,'transient','denied']);
  await hook.settle();
  const active=hook.bound();
  await hook.advance(10_000);
  assert.equal(hook.calls(),2);
  assert.equal(hook.bound(),active);
  await hook.advance(1_000);
  assert.equal(hook.calls(),3);
  assert.equal(hook.bound(),null);
  assert.equal(hook.timers(),0);
  hook.cleanup();
});

test('refresh retries are bounded and grant expires even when refresh stays unavailable',async()=>{
  const hook=playbackHook([40_000,'transient','transient','transient','transient']);
  await hook.settle();
  const active=hook.bound();
  await hook.advance(39_999);
  assert.equal(hook.calls(),5);
  assert.equal(hook.bound(),active);
  await hook.advance(1);
  assert.equal(hook.bound(),null);
  assert.equal(hook.timers(),0);
  hook.cleanup();
});

test('the prior grant expires during a pending refresh and stale replies cannot revive a disposed hook',async()=>{
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const hook=playbackHook([40_000,()=>pending]);
  await hook.settle();
  await hook.advance(40_000);
  assert.equal(hook.calls(),2);
  assert.equal(hook.bound(),null);
  hook.cleanup();
  finish({postId,...grant,expiresAt:new Date(100_000).toISOString()});
  await hook.settle();
  assert.equal(hook.bound(),null);
  assert.equal(hook.timers(),0);
});

const qaSigningKey=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
const qaUid='1'.repeat(32);
const qaName='nelyon-creator-qa-11111111-1111-4111-8111-111111111111';
const qaAsset='54000000-0000-4000-8000-000000000002';
const qaDraft='54000000-0000-4000-8000-000000000099';

// Exercise the actual signing and playback handlers with a synthetic transport.
// No credentials, PostgreSQL or provider requests are needed for these failures.
async function playbackProbe({variant='variant.m3u8',segment='chunk.mp4',segmentStatus=200,segmentBody=Buffer.from('0000000c6d6f6f66000000000000000c6d64617400000000','hex'),thumbnailStatus=200}={}){
  const host='customer-qatest.cloudflarestream.com';
  const inputs={
    ACCOUNT_ID:'2'.repeat(32),TOKEN:'qa-test-only',UID:qaUid,SIGNING_KEY_ID:'3'.repeat(32),
    SIGNING_KEY_JWK_B64:Buffer.from(JSON.stringify(qaSigningKey.export({format:'jwk'}))).toString('base64'),
    NAME:qaName,CLIP_BYTES:'1234',CLIP_SHA256:'a'.repeat(64),
  };
  const environment=Object.fromEntries(Object.entries(inputs).map(([key,value])=>['NELYON_CREATOR_QA_STREAM_'+key,value]));
  const requested=[];
  const segmentRequests=[];
  const fetchImpl=async(url,options)=>{
    const parsed=new URL(url);
    if(parsed.hostname==='api.cloudflare.com'){
      assert.equal(options.headers.Authorization,'Bearer qa-test-only');
      return Response.json({success:true,result:{uid:qaUid,readyToStream:true,requireSignedURLs:true,status:{state:'ready'},
        creator:postId,meta:{name:qaName,asset_id:qaAsset,draft_id:qaDraft,environment:'development',purpose:'publication_draft_video'},
        duration:8,size:1234,playback:{hls:'https://'+host+'/'+qaUid+'/manifest/video.m3u8'}}});
    }
    requested.push(parsed.pathname.split('/').at(-1));
    assert.equal(parsed.hostname,host);
    assert.equal(options.headers,undefined);
    if(parsed.pathname==='/'+qaUid+'/manifest/video.m3u8'&&!parsed.search)return new Response(null,{status:403});
    if(parsed.pathname.endsWith('/video.m3u8'))return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=60000\n'+variant+'\n');
    if(parsed.pathname.endsWith('/variant.m3u8'))return new Response('#EXTM3U\n#EXTINF:4.0,\n'+segment+'\n');
    if(parsed.pathname.endsWith('/chunk.mp4')){
      segmentRequests.push(parsed.href);
      assert.equal(options.redirect,'manual');
      // One synthetic fragment with two boxed payloads.
      return new Response(segmentBody,{status:segmentStatus});
    }
    if(parsed.pathname.endsWith('/thumbnail.jpg'))return new Response(Buffer.from([255,216,255,217]),{status:thumbnailStatus});
    throw new Error('unexpected synthetic route');
  };
  const proof=await prepareSignedReelLiveProviderProof({read,environment,fetchImpl});
  const first={actor:postId,asset:qaAsset,draft:{id:qaDraft}};
  const roleScalar=(role,query,actor)=>{
    if(query.includes('get_my_publication_draft_v1'))return actor===postId?JSON.stringify({kind:'reel',state:'draft',asset_ids:[qaAsset]}):'null';
    if(query.includes('video_asset_links'))return JSON.stringify([{asset_id:qaAsset,owner_id:postId}]);
    if(query.includes('video_assets'))return JSON.stringify([{...asset,id:qaAsset,owner_id:postId,cloudflare_uid:qaUid,duration_seconds:8}]);
    if(query.includes('get_published_reel_playback_v1'))return query.includes(qaDraft)?'null':JSON.stringify({post_id:viewerId,owner_id:postId,asset_id:qaAsset});
    throw new Error('unexpected synthetic query');
  };
  const context={first,roleScalar,otherOwner:ownerId,post:viewerId};
  await proof.beforeCommit(context);
  return {proof,requested,segmentRequests,play:()=>proof.afterCommit(context)};
}

test('Stream proof distinguishes rejected child URLs from provider HTTP failures without logging signed URLs',async()=>{
  for(const [options,stage,httpStatus] of [
    [{variant:'https://outside.invalid/private-value.m3u8'},'variant_manifest_url',undefined],
    [{segment:'/'+qaUid+'/segments/chunk.mp4'},'video_segment_url',undefined],
    [{segmentStatus:403},'video_segment_http',403],
    [{thumbnailStatus:503},'thumbnail_http',503],
  ]){
    const {proof,requested,play}=await playbackProbe(options);
    await assert.rejects(play());
    const diagnostic=proof.diagnostic();
    assert.equal(diagnostic.stage,stage);
    assert.equal(diagnostic.httpStatus,httpStatus);
    assert.doesNotMatch(JSON.stringify(diagnostic),/https?:|private-value|qa-test-only|[0-9a-f]{32}|eyJ/);
    if(!httpStatus)assert.ok(!requested.includes('chunk.mp4')&&!requested.includes('private-value.m3u8'));
  }
});

test('signed child playlist and fMP4 segment succeed with a synthetic transport only',async()=>{
  const {proof,requested,play}=await playbackProbe({variant:'variant.m3u8?quality=auto',segment:'../segments/chunk.mp4'});
  await play();
  const report=proof.finish({checks:0});
  assert.equal(report.actualCloudflareStream,false);
  assert.equal(report.receipts.publicRedirect,307);
  assert.equal(report.deliveries.videoSegment.status,200);
  assert.equal(requested.filter(value=>value==='chunk.mp4').length,1);
});

test('Stream proof follows only the exact MP4 link from a verified variant on the same customer host',async()=>{
  const segment='/'+qaUid+'/media/chunk.mp4?sample=opaque-test&seq=1';
  const {proof,segmentRequests,play}=await playbackProbe({segment});
  await play();
  assert.deepEqual(segmentRequests,['https://customer-qatest.cloudflarestream.com'+segment]);
  const report=proof.finish({checks:0});
  assert.equal(report.actualCloudflareStream,false);
  assert.equal(report.deliveries.videoSegment.authorization,'authenticated_playlist');
  assert.doesNotMatch(JSON.stringify(report),/opaque-test|cloudflarestream\.com|eyJ/);
});

test('a relative Stream segment may return to the origin before naming the same asset',async()=>{
  const link='/'+qaUid+'/media/chunk.mp4?sample=opaque-test&seq=1';
  for(const [variant,prefix] of [['variant.m3u8','../../'],['hd/variant.m3u8','../../../']]){
    const {proof,segmentRequests,play}=await playbackProbe({variant,segment:prefix+link.slice(1)});
    await play();
    assert.deepEqual(segmentRequests,['https://customer-qatest.cloudflarestream.com'+link]);
    const report=proof.finish({checks:0});
    assert.equal(report.actualCloudflareStream,false);
    assert.equal(report.deliveries.videoSegment.authorization,'authenticated_playlist');
  }
});

test('query-bearing segments cannot change asset, origin, endpoint or the signed manifest chain',async()=>{
  const path='/'+qaUid+'/media/chunk.mp4?sample=opaque-test';
  for(const segment of [
    path.replace(qaUid,'4'.repeat(32)),path+'&uid='+'4'.repeat(32),path.replace('/media/','/downloads/'),
    path.replace('/media/','/media/../'),path.replace('/media/','/media%2f'),
    'https://outside.invalid'+path,'https://user@customer-qatest.cloudflarestream.com'+path,
    path+'#fragment',path.replace('sample=opaque-test',''),path.replace(qaUid,'bad.jwt.sign'),
    '/'+qaUid+'/manifest/chunk.mp4?sample=opaque-test',
    'chunk.mp4?uid='+'4'.repeat(32),'../segments/chunk.mp4?uid='+'4'.repeat(32),
    'chunk.mp4#','..\\segments/chunk.mp4','chunk.mp4?token=bad.jwt.sign',
    ' '+path,path+'&sample=other',path+' ',
    '../..'+path.replace(qaUid,'4'.repeat(32)),'../../..'+path,'../..'+path.replace('/media/','/media/../'),
    '../..'+path.replace('/media/','/media%2f'),'../..'+path.replace('/media/','/media//'),
    '..'+path,'../..'+path.replace('/media/','/downloads/'),'../..'+path.replace('/media/','/media/%2e%2e/'),
  ]){
    const {proof,segmentRequests,play}=await playbackProbe({segment});
    await assert.rejects(play());
    assert.equal(proof.diagnostic().stage,'video_segment_url');
    assert.equal(segmentRequests.length,0);
    assert.doesNotMatch(JSON.stringify(proof.diagnostic()),/https?:|opaque-test|qa-test-only|[0-9a-f]{32}|eyJ/);
  }
  const {proof,segmentRequests,play}=await playbackProbe({segment:path,segmentStatus:302});
  await assert.rejects(play());
  assert.equal(segmentRequests.length,1);
  assert.equal(proof.diagnostic().httpStatus,302);
});

test('a truncated fragment or a header without media bytes cannot prove delivery',async()=>{
  for(const segmentBody of [Buffer.from('0000moof'),Buffer.from('0000000c6d6f6f6600000000','hex'),
    Buffer.from('0000000cedefefe6000000000000000c6d64617400000000','hex'),
    Buffer.from('0000000c6d6f6f6600000000000000106d64617401','hex')]){
    const {proof,play}=await playbackProbe({segmentBody});
    await assert.rejects(play());
    assert.equal(proof.diagnostic().stage,'video_segment_body');
  }
});

test('the signed variant must be an unambiguous direct playlist entry',async()=>{
  for(const variant of [' variant.m3u8','variant.m3u8#','variant.m3u8\\','variant.m3u8 ']){
    const {proof,requested,play}=await playbackProbe({variant});
    await assert.rejects(play());
    assert.equal(proof.diagnostic().stage,'variant_playlist');
    assert.ok(!requested.includes('variant.m3u8'));
  }
});
