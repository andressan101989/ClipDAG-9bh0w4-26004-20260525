// PostgreSQL 17 loopback-only proof for WEB-CONTROL-CENTERS-C2.
// No project URL, remote credential, provider call or production mutation is
// accepted. The disposable cluster is removed in finally.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo=resolve(import.meta.dirname,'..');
const scratch='D:/CodexTemp/web-control-centers-c2/postgres';
const pgBin='D:/CodexTemp/postgres-17.11-disposable/pgsql/bin';
mkdirSync(scratch,{recursive:true});
assert.ok(existsSync(join(pgBin,'postgres.exe')),'PostgreSQL 17 disposable binaries missing');
const names=readdirSync(join(repo,'supabase/migrations'))
  .filter(name=>name.endsWith('_web_control_centers_c2_reel_scheduling_adapter.sql'));
assert.equal(names.length,1,'C2 migration missing or ambiguous');
const read=relative=>readFileSync(join(repo,relative),'utf8');

const owner='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const reelDraft='31000000-0000-4000-8000-000000000001';
const reelDraft2='31000000-0000-4000-8000-000000000002';
const photoDraft='31000000-0000-4000-8000-000000000003';
const reelAsset='32000000-0000-4000-8000-000000000001';
const reelAsset2='32000000-0000-4000-8000-000000000002';
const reelSchedule='33000000-0000-4000-8000-000000000001';
const reelSchedule2='33000000-0000-4000-8000-000000000002';
const photoScheduleCommand='34000000-0000-4000-8000-000000000001';
const reelClaim='35000000-0000-4000-8000-000000000001';
const reelClaim2='35000000-0000-4000-8000-000000000002';
const operation='36000000-0000-4000-8000-000000000001';
const operation2='36000000-0000-4000-8000-000000000002';

const listener=createServer();
await new Promise((ok,fail)=>{listener.once('error',fail);listener.listen(0,'127.0.0.1',ok);});
const port=listener.address().port;
await new Promise(ok=>listener.close(ok));

const environment={...process.env,TEMP:scratch,TMP:scratch,npm_config_cache:join(scratch,'npm-cache')};
for(const key of Object.keys(environment)) {
  if(/^(PG|SUPABASE|CLOUDFLARE|CF_|GITHUB|GH_)/i.test(key)) delete environment[key];
}
Object.assign(environment,{
  PGHOST:'127.0.0.1',PGHOSTADDR:'127.0.0.1',PGCONNECT_TIMEOUT:'3',PGSSLMODE:'disable',
});
const cluster=mkdtempSync(join(scratch,'c2-proof-'));
assert.equal(resolve(dirname(cluster)),resolve(scratch));
assert.ok(basename(cluster).startsWith('c2-proof-'));

let started=false,stopped=false,removed=false,failure,checks=0;
function invoke(tool,args,input,allowFailure=false){
  const result=spawnSync(join(pgBin,`${tool}.exe`),args,{
    input,encoding:'utf8',env:environment,windowsHide:true,timeout:180_000,
    stdio:tool==='pg_ctl'?'ignore':'pipe',
  });
  if(!allowFailure) assert.equal(result.status,0,`${tool}: ${result.error?.message??''}\n${result.stderr??result.stdout??''}`);
  return result;
}
const connection=['-X','--no-password','-qAt','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','c2proof','-v','ON_ERROR_STOP=1'];
const sql=(source,allow=false)=>invoke('psql',connection,source,allow);
const scalar=source=>sql(source).stdout.trim();
const asRole=(role,actor,source,allow=false)=>sql(
  `begin;set local role ${role};select pg_catalog.set_config('request.jwt.claim.role','${role}',true);`+
  `select pg_catalog.set_config('request.jwt.claim.sub','${actor??''}',true);${source};commit;`,allow
);
const roleScalar=(role,actor,source)=>asRole(role,actor,source).stdout.trim().split(/\r?\n/)
  .filter(line=>line!==role&&line!==actor&&line!=='').at(-1);
const denied=(role,actor,source,pattern)=>{
  const result=asRole(role,actor,source,true);
  assert.notEqual(result.status,0,`${source} unexpectedly succeeded`);
  assert.match(result.stderr,new RegExp(pattern,'i'));
  checks++;
};

try{
  invoke('initdb',['-D',cluster,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8','--no-sync']);
  started=true;
  invoke('pg_ctl',['-D',cluster,'-l',join(cluster,'server.log'),'-o',
    `-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
    '-w','-t','30','start']);
  invoke('createdb',['-h','127.0.0.1','-p',String(port),'-U','postgres','c2proof']);
  sql(read('tests/fixtures/web-control-centers-c2-reel-scheduling-security.sql'));
  sql(read(`supabase/migrations/${names[0]}`));

  assert.equal(scalar(`select activation_state||':'||publication_boundary_enabled::text||':'||capability
    from private.publication_reel_schedule_policy where singleton`),
  'not_proven:false:stream_require_signed_urls_transition'); checks++;
  assert.equal(scalar(`select pg_catalog.string_agg(c.relrowsecurity::text||':'||c.relforcerowsecurity::text,',' order by c.relname)
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='private' and c.relname in('publication_reel_schedule_policy','publication_schedule_stream_operations','publication_schedule_stream_reconcile_receipts','publication_schedule_stream_events')`),
  'true:true,true:true,true:true,true:true'); checks++;
  assert.equal(scalar(`select pg_catalog.bool_or(pg_catalog.has_table_privilege('authenticated',c.oid,'select'))::text
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
    where n.nspname='private' and c.relname like 'publication_schedule_stream_%'`),'false'); checks++;

  sql(`insert into auth.users(id) values('${owner}'),('${other}');
    insert into private.publication_drafts(id,owner_id,kind) values
      ('${reelDraft}','${owner}','reel'),('${reelDraft2}','${owner}','reel'),
      ('${photoDraft}','${owner}','photo');
    insert into public.video_assets(
      id,owner_id,provider,purpose,visibility,status,cloudflare_uid,mime_type,
      size_bytes,max_duration_seconds,duration_seconds,provider_metadata,ready_at,
      lifecycle_contract_version,publication_draft_generation
    ) values
      ('${reelAsset}','${owner}','cloudflare_stream','publication_draft_video','private','ready',
       'provider-c2-one','video/mp4',1048576,60,30,'{"require_signed_urls":true}',clock_timestamp(),1,1),
      ('${reelAsset2}','${owner}','cloudflare_stream','publication_draft_video','private','ready',
       'provider-c2-two','video/mp4',2097152,60,45,'{"require_signed_urls":true}',clock_timestamp(),1,1);
    insert into public.video_asset_links(asset_id,owner_id,entity_type,entity_id,slot,position) values
      ('${reelAsset}','${owner}','publication_draft','${reelDraft}','media',0),
      ('${reelAsset2}','${owner}','publication_draft','${reelDraft2}','media',0);`);

  denied('authenticated',owner,
    `select public.schedule_my_publication_draft_v1('${reelDraft}',1,'${photoScheduleCommand}',
      (clock_timestamp()+interval '1 day')::timestamp,'UTC',0)`,
    'publication_reel_schedule_not_proven');
  assert.equal(scalar(`select count(*) from private.publication_schedules where draft_id='${reelDraft}'`),'0'); checks++;
  denied('authenticated',other,
    `select public.schedule_my_publication_draft_v1('${reelDraft}',1,'${photoScheduleCommand}',
      (clock_timestamp()+interval '1 day')::timestamp,'UTC',0)`,
    'publication_draft_not_found');

  const photo=JSON.parse(roleScalar('authenticated',owner,
    `select public.schedule_my_publication_draft_v1('${photoDraft}',1,'${photoScheduleCommand}',
      (clock_timestamp()+interval '1 day')::timestamp,'UTC',0)`));
  assert.equal(photo.kind,'b2_core'); assert.equal(photo.state,'scheduled'); checks++;
  const photoSchedule=photo.id;
  assert.equal(scalar(`select count(*) from private.publication_schedule_stream_operations`),'0'); checks++;

  const source=JSON.parse(scalar(`select private.require_publication_reel_source_v1('${owner}','${reelDraft}')`));
  assert.equal(source.asset_id,reelAsset); assert.equal(source.source_generation,1);
  assert.match(source.source_fingerprint,/^[0-9a-f]{64}$/); checks++;
  denied('authenticated',other,
    `select private.require_publication_reel_source_v1('${owner}','${reelDraft}')`,
    'permission denied');
  const wrongSource=sql(`select private.require_publication_reel_source_v1('${other}','${reelDraft}')`,true);
  assert.notEqual(wrongSource.status,0); assert.match(wrongSource.stderr,/source_invalid/i); checks++;

  // Fixture-only synthetic rows exercise durable journal transitions. The
  // shipped policy constraint remains unchanged and no owner enable path exists.
  sql(`alter table private.publication_schedules disable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedules(
      id,owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,
      state,scheduled_for,local_scheduled_at,next_attempt_at,claim_token,claim_expires_at,
      attempt_count,max_attempts
    ) values(
      '${reelSchedule}','${owner}','${reelDraft}',1,pg_catalog.gen_random_uuid(),repeat('b',64),
      'claimed',clock_timestamp(),clock_timestamp() at time zone 'UTC',clock_timestamp(),
      '${reelClaim}',clock_timestamp()+interval '2 minutes',1,5
    ),(
      '${reelSchedule2}','${owner}','${reelDraft2}',1,pg_catalog.gen_random_uuid(),repeat('c',64),
      'claimed',clock_timestamp(),clock_timestamp() at time zone 'UTC',clock_timestamp(),
      '${reelClaim2}',clock_timestamp()+interval '2 minutes',1,5
    );
    alter table private.publication_schedules enable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedule_stream_operations(
      operation_id,schedule_id,generation,source_asset_id,source_generation,
      source_fingerprint,state,claim_token_hash
    ) values(
      '${operation}','${reelSchedule}',1,'${reelAsset}',1,
      private.publication_reel_source_fingerprint_v1('${reelDraft}',
        (select asset from public.video_assets asset where id='${reelAsset}')),
      'reserved',encode(extensions.digest(convert_to('${reelClaim}','UTF8'),'sha256'),'hex')
    );`);
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${operation}'`),'reserved'); checks++;

  const duplicate=sql(`insert into private.publication_schedule_stream_operations(
      operation_id,schedule_id,generation,source_asset_id,source_generation,
      source_fingerprint,state,claim_token_hash
    ) values(
      '${operation2}','${reelSchedule2}',1,'${reelAsset}',1,repeat('d',64),'reserved',repeat('e',64)
    )`,true);
  assert.notEqual(duplicate.status,0); assert.match(duplicate.stderr,/unresolved_source|duplicate key/i); checks++;

  const begun=JSON.parse(scalar(`select private.transition_publication_schedule_stream_operation_v1(
    '${operation}','{reserved}','external_pending',null,null)`));
  assert.equal(begun.state,'external_pending'); assert.equal(begun.replayed,false); checks++;
  const replayed=JSON.parse(scalar(`select private.transition_publication_schedule_stream_operation_v1(
    '${operation}','{reserved}','external_pending',null,null)`));
  assert.equal(replayed.state,'external_pending'); assert.equal(replayed.replayed,true); checks++;

  const unknown=JSON.parse(roleScalar('service_role',null,
    `select public.mark_publication_schedule_stream_unknown_v1('${reelSchedule}',1,'${reelClaim}')`));
  assert.equal(unknown.state,'reconcile_pending');
  assert.equal(scalar(`select state from private.publication_schedules where id='${reelSchedule}'`),'reconcile_pending'); checks++;

  const claimed=JSON.parse(roleScalar('service_role',null,
    `select claim from public.claim_publication_schedule_stream_reconciliations_v1(10) claim
      where claim->>'operation_id'='${operation}'`));
  assert.equal(claimed.operation_id,operation); assert.equal(claimed.provider_reference,'provider-c2-one'); checks++;
  const oldObserved=JSON.parse(roleScalar('service_role',null,
    `select public.reconcile_publication_schedule_stream_operation_v1(
      '${operation}','${claimed.reconcile_token}','provider-c2-one',true)`));
  assert.equal(oldObserved.state,'reconcile_pending'); checks++;
  const claimedAgain=JSON.parse(roleScalar('service_role',null,
    `select claim from public.claim_publication_schedule_stream_reconciliations_v1(10) claim
      where claim->>'operation_id'='${operation}'`));
  const externallyObserved=JSON.parse(roleScalar('service_role',null,
    `select public.reconcile_publication_schedule_stream_operation_v1(
      '${operation}','${claimedAgain.reconcile_token}','provider-c2-one',false)`));
  assert.equal(externallyObserved.state,'external_observed');
  assert.equal(scalar(`select state from private.publication_schedules where id='${reelSchedule}'`),'reconcile_pending'); checks++;

  const retained=sql(`delete from public.video_asset_links where asset_id='${reelAsset}'`,true);
  assert.notEqual(retained.status,0); assert.match(retained.stderr,/publication_reel_schedule_asset_in_use/); checks++;
  const reelRevision=scalar(`select revision from private.publication_schedules where id='${reelSchedule}'`);
  const cancelled=JSON.parse(roleScalar('authenticated',owner,
    `select public.cancel_my_publication_schedule_v1('${reelSchedule}',${reelRevision},pg_catalog.gen_random_uuid())`));
  assert.equal(cancelled.state,'cancelled');
  assert.equal(scalar(`select count(*) from public.video_asset_links where asset_id='${reelAsset}'`),'1'); checks++;

  // A valid claim cannot begin a provider mutation because the C2 policy is
  // fixed NOT_PROVEN. No journal row is created by the service path.
  denied('service_role',null,
    `select public.begin_publication_schedule_stream_operation_v1('${reelSchedule2}',1,'${reelClaim2}')`,
    'publication_reel_schedule_not_proven');
  denied('service_role',null,
    `select public.publish_publication_schedule_v1('${reelSchedule2}',1,'${reelClaim2}')`,
    'publication_reel_schedule_not_proven');

  sql(`update private.publication_schedules set state='claimed',claim_token='${reelClaim2}',
    claim_expires_at=clock_timestamp()+interval '2 minutes',attempt_count=1
    where id='${photoSchedule}'`);
  const imagePrepared=JSON.parse(roleScalar('service_role',null,
    `select public.prepare_publication_schedule_v1('${photoSchedule}',1,'${reelClaim2}')`));
  assert.equal(Object.hasOwn(imagePrepared,'adapter_kind'),false);
  assert.ok(Array.isArray(imagePrepared.items)&&imagePrepared.items.length===1);
  assert.equal(Array.isArray(imagePrepared.items),true); checks++;

  denied('authenticated',owner,
    `select count(*) from private.publication_schedule_stream_operations`,
    'permission denied');
  const immutable=sql(`update private.publication_schedule_stream_events set event='changed'`,true);
  assert.notEqual(immutable.status,0); assert.match(immutable.stderr,/audit_immutable/); checks++;
  assert.equal(scalar(`select to_regclass('public.videos') is null and to_regclass('private.publication_receipts') is null and to_regclass('private.content_safety_scans') is null`),'t'); checks++;
}catch(error){failure=error;}finally{
  if(started){
    const stop=invoke('pg_ctl',['-D',cluster,'-m','immediate','-w','-t','30','stop'],undefined,true);
    stopped=stop.status===0;
  }
  try{
    rmSync(cluster,{recursive:true,force:true,maxRetries:4,retryDelay:250});
    removed=!existsSync(cluster);
  }catch{}
}
if(failure) throw failure;
assert.equal(stopped,true,'disposable server must stop');
assert.equal(removed,true,'disposable directory must be removed');
console.log(`C2_REEL_SCHEDULING_DISPOSABLE_PASS ${JSON.stringify({checks,serverStopped:stopped,directoryRemoved:removed})}`);
