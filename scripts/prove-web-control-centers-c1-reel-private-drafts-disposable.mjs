// PostgreSQL 17 loopback-only proof for WEB-CONTROL-CENTERS-C1.
// This script accepts no project URL or production credential and removes its
// disposable cluster in finally. It deliberately starts from the same B1/B2
// controlled baseline used by their proofs.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo=resolve(import.meta.dirname,'..');
const scratch='D:/CodexTemp/web-control-centers-c1-reel-private-drafts/postgres';
const pgBin='D:/CodexTemp/postgres-17.11-disposable/pgsql/bin';
mkdirSync(scratch,{recursive:true});
assert.ok(existsSync(join(pgBin,'postgres.exe')),'PostgreSQL 17 disposable binaries missing');
const c1Names=readdirSync(join(repo,'supabase/migrations'))
  .filter(name=>name.endsWith('_web_control_centers_c1_reel_private_drafts.sql'));
assert.equal(c1Names.length,1,'C1 migration missing or ambiguous');

const read=relative=>readFileSync(join(repo,relative),'utf8');
function extractFunction(source,signature){
  const start=source.indexOf(signature); assert.ok(start>=0,`missing ${signature}`);
  const tail=source.slice(start); const opening=/\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening); const end=tail.indexOf(opening[1],opening.index+opening[0].length);
  assert.ok(end>=0); return tail.slice(0,tail.indexOf(';',end+opening[1].length)+1);
}

const owner='11111111-1111-4111-8111-111111111111';
const otherOwner='22222222-2222-4222-8222-222222222222';
const privateAssets=Array.from({length:5},(_,i)=>`30000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const publicAssets=Array.from({length:4},(_,i)=>`40000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
const restrictedOwner='99999999-9999-4999-8999-999999999999';
const publishers=read('supabase/migrations/20260726106000_serialize_media_asset_linking_and_deletion.sql');
const storiesB1=read('supabase/migrations/20261027042552_stories_v2_interactive_b1.sql');
const storyCleanupWrapper=extractFunction(
  storiesB1,
  'create function public.cleanup_stale_creator_premium_video_records('
);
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

// Effective pre-C1 Stream schema. The C1 migration is required to preserve all
// named constraints, policies and function signatures while adding one purpose.
const streamSetup=`
create table public.video_assets(
 id uuid primary key,owner_id uuid not null references auth.users(id),provider text not null default 'cloudflare_stream',
 purpose text not null,visibility text not null,status text not null,cloudflare_uid text unique,mime_type text not null,
 size_bytes bigint not null,original_filename text,max_duration_seconds integer not null,duration_seconds numeric,
 width integer,height integer,hls_url text,dash_url text,thumbnail_url text,upload_expires_at timestamptz,
 provider_status text,provider_progress numeric,provider_metadata jsonb not null default '{}'::jsonb,error_code text,
 error_message text,last_provider_check_at timestamptz,ready_at timestamptz,delete_attempts integer not null default 0,
 next_cleanup_attempt_at timestamptz,deleted_at timestamptz,created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),lifecycle_contract_version integer not null default 1,
 post_delete_verification_attempts integer not null default 0,provider_absence_verified_at timestamptz,
 provider_absence_recheck_after timestamptz,
 constraint video_assets_provider_check check(provider='cloudflare_stream'),
 constraint video_assets_purpose_check check(purpose in('feed_video','business_library','creator_premium_video','story_video')),
 constraint video_assets_visibility_check check(visibility in('public','private')),
 constraint video_assets_status_check check(status in('pending','uploading','processing','ready','failed','delete_pending','deleted')),
 constraint video_assets_size_check check(size_bytes between 1 and 200000000),
 constraint video_assets_duration_limit_check check((purpose='creator_premium_video' and max_duration_seconds between 1 and 180) or (purpose='story_video' and max_duration_seconds=15) or (purpose not in('creator_premium_video','story_video') and max_duration_seconds between 1 and 60)),
 constraint video_assets_creator_premium_contract_check check(purpose not in('creator_premium_video','story_video') or visibility='private'),
 constraint video_assets_ready_invariants_check check(status<>'ready' or (cloudflare_uid is not null and ready_at is not null and duration_seconds>0))
);
create table public.video_asset_links(
 id uuid primary key default gen_random_uuid(),asset_id uuid not null references public.video_assets(id) on delete cascade,
 owner_id uuid not null references auth.users(id),entity_type text not null,entity_id uuid not null,slot text not null default 'video',
 position integer not null default 0,created_at timestamptz not null default now(),
 constraint video_asset_links_entity_type_check check(entity_type in('video_post','story','exclusive_content','ai_avatar','creator_premium_content')),
 constraint video_asset_links_position_check check(position>=0),
 constraint video_asset_links_unique_entity_slot_position unique(entity_type,entity_id,slot,position),
 constraint video_asset_links_unique_asset_entity_slot_position unique(asset_id,entity_type,entity_id,slot,position),
 constraint video_asset_links_story_shape_check check(entity_type<>'story' or(slot='media' and position=0))
);
alter table public.video_assets enable row level security;
alter table public.video_asset_links enable row level security;
create policy video_assets_select_own on public.video_assets for select to authenticated using(owner_id=auth.uid() and purpose<>'creator_premium_video');
create policy video_asset_links_select_own on public.video_asset_links for select to authenticated using(owner_id=auth.uid() and entity_type<>'creator_premium_content');
grant select on public.video_assets,public.video_asset_links to authenticated;
grant all on public.video_assets,public.video_asset_links to service_role;
create function private.guard_video_asset_link_lifecycle_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare v_status text;begin select status into v_status from public.video_assets where id=new.asset_id for update;
if found and v_status<>'ready' then raise exception using errcode='55000',message='video_asset_link_lifecycle_invalid';end if;return new;end$$;
create trigger video_asset_links_guard_lifecycle_c1 before insert or update on public.video_asset_links
for each row execute function private.guard_video_asset_link_lifecycle_v1();
create function public.reserve_stream_upload_asset(p_asset_id uuid,p_owner_id uuid,p_mime_type text,p_size_bytes bigint,p_original_filename text,p_purpose text)
returns text language plpgsql security definer set search_path='' as $$begin
if p_purpose not in('feed_video','business_library','creator_premium_video','story_video') then raise exception using errcode='22023',message='invalid_stream_reservation';end if;
insert into public.video_assets(id,owner_id,provider,purpose,visibility,status,mime_type,size_bytes,original_filename,max_duration_seconds,upload_expires_at,lifecycle_contract_version)
values(p_asset_id,p_owner_id,'cloudflare_stream',p_purpose,case when p_purpose in('creator_premium_video','story_video') then 'private' else 'public' end,'pending',p_mime_type,p_size_bytes,p_original_filename,case when p_purpose='creator_premium_video' then 180 when p_purpose='story_video' then 15 else 60 end,clock_timestamp()+interval '15 minutes',1);
return 'created';end$$;
revoke all on function public.reserve_stream_upload_asset(uuid,uuid,text,bigint,text,text) from public,anon,authenticated,service_role;
grant execute on function public.reserve_stream_upload_asset(uuid,uuid,text,bigint,text,text) to service_role;
create function private.schedule_video_asset_deletion_v1(p_asset_id uuid,p_owner_id uuid,p_required_purpose text default null)
returns text language plpgsql security definer set search_path='' as $$begin
if exists(select 1 from public.video_asset_links where asset_id=p_asset_id) then return 'linked';end if;
update public.video_assets set status='delete_pending',next_cleanup_attempt_at=clock_timestamp() where id=p_asset_id and owner_id=p_owner_id and(p_required_purpose is null or purpose=p_required_purpose) and status<>'deleted';
return case when found then 'scheduled' else 'not_found' end;end$$;
revoke all on function private.schedule_video_asset_deletion_v1(uuid,uuid,text) from public,anon,authenticated,service_role;
create function private.record_media_lifecycle_audit_v1(
 p_asset_id uuid,p_target_type text,p_provider text,p_operation text,p_attempt integer,
 p_provider_outcome text,p_provider_request_id text,p_audit_outcome text
) returns void language plpgsql security definer set search_path='' as $$begin null;end$$;
revoke all on function private.record_media_lifecycle_audit_v1(uuid,text,text,text,integer,text,text,text)
from public,anon,authenticated,service_role;
create function private.story_b1_take_worker_lane_v1(p_worker_name text)
returns text language sql security definer set search_path='' as $$select 'core'::text$$;
revoke all on function private.story_b1_take_worker_lane_v1(text) from public,anon,authenticated,service_role;
create function private.cleanup_stale_stream_video_records_b1_core(p_limit integer default 50)
returns table(id uuid,cloudflare_uid text,purpose text,delete_attempts integer,operation text,failure_exhausts boolean)
language sql security definer set search_path='' as $$
select null::uuid,null::text,null::text,null::integer,null::text,null::boolean where false
$$;
revoke all on function private.cleanup_stale_stream_video_records_b1_core(integer) from public,anon,authenticated,service_role;
${storyCleanupWrapper}
`;

const listener=createServer();
await new Promise((ok,fail)=>{listener.once('error',fail);listener.listen(0,'127.0.0.1',ok);});
const port=listener.address().port; await new Promise(ok=>listener.close(ok));
const environment={...process.env,TEMP:scratch,TMP:scratch,npm_config_cache:join(scratch,'npm-cache')};
for(const key of Object.keys(environment)) if(/^PG/i.test(key)) delete environment[key];
Object.assign(environment,{PGHOST:'127.0.0.1',PGHOSTADDR:'127.0.0.1',PGCONNECT_TIMEOUT:'3',PGSSLMODE:'disable'});
const cluster=mkdtempSync(join(scratch,'c1-proof-'));
assert.equal(resolve(dirname(cluster)),resolve(scratch)); assert.ok(basename(cluster).startsWith('c1-proof-'));
let started=false,stopped=false,removed=false,failure,checks=0;
function invoke(tool,args,input,allowFailure=false){
  const result=spawnSync(join(pgBin,`${tool}.exe`),args,{input,encoding:'utf8',env:environment,windowsHide:true,timeout:180_000,stdio:tool==='pg_ctl'?'ignore':'pipe'});
  if(!allowFailure) assert.equal(result.status,0,`${tool}: ${result.error?.message??''}\n${result.stderr??result.stdout??''}`);
  return result;
}
const connection=['-X','--no-password','-qAt','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','c1proof','-v','ON_ERROR_STOP=1'];
const sql=(source,allow=false)=>invoke('psql',connection,source,allow);
const scalar=source=>sql(source).stdout.trim();
const asUser=(actor,source,allow=false)=>sql(`begin;set local role authenticated;select pg_catalog.set_config('request.jwt.claim.sub','${actor}',true);${source};commit;`,allow);
const userScalar=(actor,source)=>asUser(actor,source).stdout.trim().split(/\r?\n/).filter(line=>line!==actor).at(-1);
const denied=(actor,source,pattern)=>{const result=asUser(actor,source,true);assert.notEqual(result.status,0);assert.match(result.stderr,new RegExp(pattern,'i'));checks++;};
const command=index=>`71000000-0000-4000-8000-${String(index).padStart(12,'0')}`;

try{
  invoke('initdb',['-D',cluster,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8','--no-sync']);
  started=true;
  invoke('pg_ctl',['-D',cluster,'-l',join(cluster,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,'-w','-t','30','start']);
  invoke('createdb',['-h','127.0.0.1','-p',String(port),'-U','postgres','c1proof']);
  sql(setup);
  sql(read('supabase/migrations/20261102065812_web_control_centers_b1_publication_drafts.sql'));
  sql(read('supabase/migrations/20261107053930_web_control_centers_b1_qa_c3_draft_list_recovery.sql'));
  // Existing B2 disposable-only doubles; this proof is for the SQL predecessor chain, not live cron.
  sql(read('tests/fixtures/web-control-centers-b2-cron-stubs.sql'));
  sql(read('supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'));
  sql(streamSetup);
  const storyCleanupBefore=scalar(`select pg_catalog.pg_get_functiondef('public.cleanup_stale_creator_premium_video_records(integer)'::regprocedure)`);
  sql(read(`supabase/migrations/${c1Names[0]}`));
  const storyCleanupAfter=scalar(`select pg_catalog.pg_get_functiondef('public.cleanup_stale_creator_premium_video_records(integer)'::regprocedure)`);
  assert.equal(storyCleanupAfter,storyCleanupBefore,'C1 must not replace the canonical Stories cleanup wrapper'); checks++;
  sql(read('tests/fixtures/web-control-centers-c1-reel-private-drafts-security.sql')); checks++;

  const empty=JSON.parse(userScalar(owner,`select public.create_my_publication_draft_v1('${command(1)}','reel','draft reel','Sin musica','{}','{}'::uuid[])`));
  assert.equal(empty.kind,'reel'); assert.deepEqual(empty.asset_ids,[]); checks++;
  assert.equal(scalar('select count(*) from public.videos'),'0');
  assert.equal(scalar('select count(*) from private.publication_receipts'),'0'); checks++;

  // The service-only reservation function name is discovered by its exact
  // C1 contract so the proof remains agnostic to a harmless private name.
  const reserve=scalar(`select n.nspname||'.'||p.proname from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and pg_catalog.pg_get_function_arguments(p.oid) like '%p_draft_id uuid%'
      and pg_catalog.pg_get_functiondef(p.oid) like '%publication_draft_video%' and pg_catalog.pg_get_functiondef(p.oid) like '%reserve_stream_upload_asset%' limit 1`);
  assert.match(reserve,/^private\./); checks++;
  const asset='81000000-0000-4000-8000-000000000001';
  const reserveArgs=scalar(`select pg_catalog.pg_get_function_identity_arguments(p.oid) from pg_catalog.pg_proc p where p.oid='${reserve}'::regproc`);
  assert.match(reserveArgs,/p_draft_id uuid/);
  // C1 implementation must keep this call shape in sync with the test fixture:
  // owner, draft, asset, file facts, expected prior asset and generation.
  const call=`select ${reserve}('${owner}','${empty.id}','${asset}','video/mp4',1048576,'draft.mp4',null,1)`;
  assert.match(scalar(call),/created|reserved/); checks++;
  assert.equal(scalar(`select purpose||':'||visibility||':'||status from public.video_assets where id='${asset}'`),'publication_draft_video:private:pending'); checks++;
  assert.equal(scalar(`select entity_type||':'||slot||':'||position from public.video_asset_links where asset_id='${asset}'`),'publication_draft:media:0'); checks++;
  denied(otherOwner,`select public.get_my_publication_draft_v1('${empty.id}')`,'publication_draft_not_found');
  assert.equal(userScalar(owner,"select count(*) from public.video_assets where purpose='publication_draft_video'"),'0'); checks++;
  assert.equal(userScalar(owner,"select count(*) from public.video_asset_links where entity_type='publication_draft'"),'0'); checks++;

  sql(`update public.video_assets set cloudflare_uid='provider-c1-ready',status='ready',duration_seconds=59,ready_at=clock_timestamp(),provider_status='ready',provider_metadata='{"require_signed_urls":true}' where id='${asset}'`);
  const ready=JSON.parse(userScalar(owner,`select public.get_my_publication_draft_v1('${empty.id}')`));
  assert.deepEqual(ready.asset_ids,[asset]); assert.equal(ready.video_status,'ready');
  assert.equal(ready.video_error_code,null); assert.equal(ready.video_generation,1); checks++;
  assert.equal(JSON.stringify(ready).match(/cloudflare|hls|dash|thumbnail|provider_metadata|upload_url/gi),null); checks++;

  // A provider reconciliation is allowed to replace provider_metadata. The
  // draft generation is durable in its own column, so retries can discover a
  // lost allocation response and later replacements continue monotonically.
  const retryDraft=JSON.parse(userScalar(owner,`select public.create_my_publication_draft_v1('${command(3)}','reel','retry reel','Sin musica','{}','{}'::uuid[])`));
  const retryAsset1='82000000-0000-4000-8000-000000000001';
  const retryAsset2='82000000-0000-4000-8000-000000000002';
  const retryAsset3='82000000-0000-4000-8000-000000000003';
  assert.match(scalar(`select ${reserve}('${owner}','${retryDraft.id}','${retryAsset1}','video/mp4',2097152,'retry.mp4',null,1)`),/created|reserved/); checks++;

  // Simulate a network response lost after the allocation transaction commits.
  // A blind retry with another asset cannot fork the reservation. The owner can
  // recover the canonical asset/generation through the safe draft projection.
  assert.equal(scalar(`select ${reserve}('${owner}','${retryDraft.id}','${retryAsset2}','video/mp4',2097152,'retry.mp4',null,1)`),'generation_conflict');
  const recovered=JSON.parse(userScalar(owner,`select public.get_my_publication_draft_v1('${retryDraft.id}')`));
  assert.deepEqual(recovered.asset_ids,[retryAsset1]); assert.equal(recovered.video_generation,1); checks++;

  sql(`update public.video_assets set provider_metadata='{"require_signed_urls":true}'::jsonb,status='failed',error_code='provider_failed',updated_at=clock_timestamp() where id='${retryAsset1}'`);
  assert.match(scalar(`select ${reserve}('${owner}','${retryDraft.id}','${retryAsset2}','video/mp4',2097152,'retry.mp4','${retryAsset1}',2)`),/created|reserved/);
  assert.equal(scalar(`select publication_draft_generation::text from public.video_assets where id='${retryAsset2}'`),'2');
  assert.equal(scalar(`select status from public.video_assets where id='${retryAsset1}'`),'delete_pending'); checks++;

  // Reconciliation overwrites provider metadata again. A second replacement
  // proves generation fencing no longer depends on that volatile JSON.
  sql(`update public.video_assets set provider_metadata='{"require_signed_urls":true}'::jsonb,status='failed',error_code='provider_failed',updated_at=clock_timestamp() where id='${retryAsset2}'`);
  assert.match(scalar(`select ${reserve}('${owner}','${retryDraft.id}','${retryAsset3}','video/mp4',2097152,'retry.mp4','${retryAsset2}',3)`),/created|reserved/);
  const thirdGeneration=JSON.parse(userScalar(owner,`select public.get_my_publication_draft_v1('${retryDraft.id}')`));
  assert.deepEqual(thirdGeneration.asset_ids,[retryAsset3]); assert.equal(thirdGeneration.video_generation,3);
  assert.equal(scalar(`select status from public.video_assets where id='${retryAsset2}'`),'delete_pending'); checks++;

  // Execute the actual table-returning production core through the unchanged
  // Stories wrapper. One claim comes from the new draft-video lane and one
  // from the pre-existing Story lane; neither can starve or replace the other.
  const cleanupStoryAsset='83000000-0000-4000-8000-000000000001';
  assert.equal(scalar(`select public.reserve_stream_upload_asset('${cleanupStoryAsset}','${owner}','video/mp4',1048576,'story-cleanup.mp4','story_video')`),'created');
  sql(`update public.video_assets set cloudflare_uid='provider-draft-cleanup',upload_expires_at=clock_timestamp()-interval '1 minute',next_cleanup_attempt_at=clock_timestamp()-interval '1 minute' where id='${retryAsset1}'`);
  sql(`update public.video_assets set cloudflare_uid='provider-story-cleanup',status='delete_pending',upload_expires_at=clock_timestamp()-interval '1 minute',next_cleanup_attempt_at=clock_timestamp()-interval '1 minute' where id='${cleanupStoryAsset}'`);
  assert.equal(
    scalar(`select pg_catalog.string_agg(cleanup.purpose||':'||cleanup.operation,',' order by cleanup.purpose) from public.cleanup_stale_creator_premium_video_records(2) cleanup`),
    'publication_draft_video:delete,story_video:delete'
  ); checks++;

  // Simulate the provider-confirmed delete and prove the canonical core emits
  // a bounded absence recheck for publication_draft_video as it does for the
  // historical lanes.
  sql(`update public.video_assets set status='deleted',provider_absence_verified_at=clock_timestamp(),provider_absence_recheck_after=clock_timestamp()-interval '1 minute' where id='${retryAsset1}'`);
  assert.equal(
    scalar(`select cleanup.purpose||':'||cleanup.operation from private.cleanup_stale_stream_video_records_b1_core(10) cleanup where cleanup.id='${retryAsset1}'`),
    'publication_draft_video:verify_absence'
  ); checks++;

  const replay=JSON.parse(userScalar(owner,`select public.create_my_publication_draft_v1('${command(1)}','reel','draft reel','Sin musica','{}','{}'::uuid[])`));
  assert.equal(replay.id,empty.id); checks++;
  denied(owner,`select public.create_my_publication_draft_v1('${command(1)}','reel','changed','Sin musica','{}','{}'::uuid[])`,'publication_draft_idempotency_conflict');
  denied(owner,`select public.schedule_my_publication_draft_v1('${empty.id}',${ready.revision},'${command(2)}',(clock_timestamp() at time zone 'UTC'+interval '1 day')::timestamp,'UTC',null)`,'publication_draft_not_found|publication_asset');
  assert.equal(scalar('select count(*) from public.videos'),'0');
  assert.equal(scalar('select count(*) from private.publication_receipts'),'0'); checks++;
}catch(error){failure=error;}finally{
  if(started){const stop=invoke('pg_ctl',['-D',cluster,'-m','immediate','-w','-t','30','stop'],undefined,true);stopped=stop.status===0;}
  try{rmSync(cluster,{recursive:true,force:true,maxRetries:4,retryDelay:250});removed=!existsSync(cluster);}catch{}
}
if(failure) throw failure;
assert.equal(stopped,true,'disposable server must stop');
assert.equal(removed,true,'disposable directory must be removed');
console.log(`C1_REEL_PRIVATE_DRAFTS_DISPOSABLE_PASS ${JSON.stringify({checks,serverStopped:stopped,directoryRemoved:removed})}`);
