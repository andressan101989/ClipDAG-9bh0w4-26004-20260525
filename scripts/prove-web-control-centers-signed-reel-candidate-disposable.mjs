// Real predecessor-chain proof for WEB-CONTROL-CENTERS-C2.
// Applies the actual B1, B2, C1 and C2 migrations to loopback PostgreSQL 17.
// It accepts no project URL or production credential and removes its container.
import assert from 'node:assert/strict';
import { proveSignedReelCandidate } from './prove-web-control-centers-signed-reel-candidate.mjs';
import { join, resolve } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { createWebControlDisposablePostgres } from './web-control-centers-disposable-postgres.mjs';

const repo=resolve(import.meta.dirname,'..');
let database;

const read=relative=>readFileSync(join(repo,relative),'utf8');
const oneMigration=suffix=>{
  const names=readdirSync(join(repo,'supabase/migrations')).filter(name=>name.endsWith(suffix));
  assert.equal(names.length,1,`${suffix} migration missing or ambiguous`);
  return `supabase/migrations/${names[0]}`;
};
const c1Path=oneMigration('_web_control_centers_c1_reel_private_drafts.sql');
const c2Path=oneMigration('_web_control_centers_c2_reel_scheduling_adapter.sql');

function extractFunction(source,signature){
  const start=source.indexOf(signature); assert.ok(start>=0,`missing ${signature}`);
  const tail=source.slice(start); const opening=/\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening); const end=tail.indexOf(opening[1],opening.index+opening[0].length);
  assert.ok(end>=0); return tail.slice(0,tail.indexOf(';',end+opening[1].length)+1);
}

const owner='11111111-1111-4111-8111-111111111111';
const otherOwner='22222222-2222-4222-8222-222222222222';
const restrictedOwner='99999999-9999-4999-8999-999999999999';
const privateAssets=Array.from({length:5},(_,i)=>`30000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const publicAssets=Array.from({length:4},(_,i)=>`40000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const publishers=read('supabase/migrations/20260726106000_serialize_media_asset_linking_and_deletion.sql');
const storiesB1=read('supabase/migrations/20261027042552_stories_v2_interactive_b1.sql');
const storyCleanupWrapper=extractFunction(storiesB1,'create function public.cleanup_stale_creator_premium_video_records(');
const replacements={
  owner,otherOwner,restrictedOwner,
  createCarousel:extractFunction(publishers,'create or replace function public.create_carousel_post('),
  createPhoto:extractFunction(publishers,'create or replace function public.create_photo_post_with_media('),
  scheduleDeletion:extractFunction(read('supabase/migrations/20261023141630_creator_premium_media_lifecycle_c1.sql'),'create or replace function public.schedule_media_asset_deletion('),
};
privateAssets.forEach((id,i)=>{replacements[`privateAssets[${i}]`]=id;});
publicAssets.forEach((id,i)=>{replacements[`publicAssets[${i}]`]=id;});
const baseline=/const setup = `([\s\S]*?)`;/.exec(read('scripts/prove-web-control-centers-b1-disposable.mjs'));
assert.ok(baseline,'B1 controlled baseline unavailable');
const setup=baseline[1].replace(/\$\{([^}]+)\}/g,(_,name)=>{
  assert.ok(Object.hasOwn(replacements,name),`unrecognized baseline variable ${name}`);
  return replacements[name];
});
const c1Proof=read('scripts/prove-web-control-centers-c1-reel-private-drafts-disposable.mjs');
const streamMatch=/const streamSetup=`([\s\S]*?)`;/.exec(c1Proof);
assert.ok(streamMatch,'C1 effective Stream predecessor schema unavailable');
const streamSetup=streamMatch[1].replace('${storyCleanupWrapper}',()=>storyCleanupWrapper);

const liveRequested=process.argv.includes('--live-provider');
let liveProvider, failure,checks=0;
const sql=(source,allow=false)=>database.sql(source,allow);
const scalar=source=>sql(source).stdout.trim();
const asRole=(role,source,actor=null,allow=false)=>sql(`begin;set local role ${role};${actor?`select pg_catalog.set_config('request.jwt.claim.sub','${actor}',true);`:''}${source};commit;`,allow);
const roleScalar=(role,source,actor=null)=>asRole(role,source,actor).stdout.trim().split(/\r?\n/).filter(line=>line!==actor).at(-1);
const denied=(role,source,pattern,actor=null)=>{const result=asRole(role,source,actor,true);assert.notEqual(result.status,0);assert.match(result.stderr,new RegExp(pattern,'i'));checks++;};
try{
  if(liveRequested) {
    const {prepareSignedReelLiveProviderProof}=await import('./prove-web-control-centers-signed-reel-live-provider.mjs');
    try { liveProvider=await prepareSignedReelLiveProviderProof({read}); } finally {
      for(const name of Object.keys(process.env)) {
        if(name.startsWith('NELYON_CREATOR_QA_STREAM_')) delete process.env[name];
      }
    }
  }
  database=createWebControlDisposablePostgres('c2real');
  await database.start();
  sql(setup);
  sql(read('supabase/migrations/20261102065812_web_control_centers_b1_publication_drafts.sql'));
  sql(read('supabase/migrations/20261107053930_web_control_centers_b1_qa_c3_draft_list_recovery.sql'));
  // Existing B2 disposable-only doubles; this proof is for the SQL predecessor chain, not live cron.
  sql(read('tests/fixtures/web-control-centers-b2-cron-stubs.sql'));
  sql(read('supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'));
  sql(streamSetup);
  sql(read(c1Path));
  const analysisFixture=read('tests/fixtures/web-control-centers-signed-reel-content-analysis-disposable.sql');
  const predecessors=analysisFixture.split('-- Shared analysis predecessors for both disposable proofs.');
  assert.equal(predecessors.length,2,'shared analysis fixture unavailable or ambiguous');
  sql(predecessors[1]);
  sql(read(c2Path));
  // The production insert trigger creates a scan before the receipt and link exist.
  // Reproduce that ordering with synthetic rows and historical activation markers.
  sql('create function private.fixture_enqueue_video_scan() returns trigger language plpgsql as $fixture$'+
    "begin insert into private.content_safety_scans(target_type,target_id) values('video',new.id); return new; end;$fixture$;"+
    'create trigger fixture_enqueue_video_scan after insert on public.videos for each row execute function private.fixture_enqueue_video_scan();'+
    'insert into private.content_safety_audio_transcripts values(gen_random_uuid());'+
    'insert into private.content_safety_visual_analyses values(gen_random_uuid());');
  checks+=await proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner,liveProvider});
}catch(error){failure=error;}finally{
  database?.stop();
}
if(failure) {
  if(!liveRequested) throw failure;
  // Never expose raw provider URLs, JWK, token, UID, SQL or SDK errors.
  const diagnostic=liveProvider?.diagnostic() ?? {stage:'provider_setup'};
  console.error('SIGNED_REEL_LIVE_PROVIDER_FAIL '+JSON.stringify({...diagnostic,containerRemoved:true}));
  process.exitCode=1;
} else if(liveProvider) {
  const evidence=liveProvider.finish({checks});
  const marker=evidence.actualCloudflareStream?'SIGNED_REEL_LIVE_PROVIDER_PASS':'SIGNED_REEL_SIMULATED_TRANSPORT_PASS';
  console.log(marker+' '+JSON.stringify({...evidence,containerRemoved:true}));
} else {
  console.log('SIGNED_REEL_CANDIDATE_DISPOSABLE_PASS '+JSON.stringify({checks,runtime:'docker-postgres17',containerRemoved:true}));
}
