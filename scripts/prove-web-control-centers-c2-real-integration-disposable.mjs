// Real predecessor-chain proof for WEB-CONTROL-CENTERS-C2.
// Applies the actual B1, B2, C1 and C2 migrations to loopback PostgreSQL 17.
// It accepts no project URL or production credential and removes its cluster.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';

const repo=resolve(import.meta.dirname,'..');
const scratch='D:/CodexTemp/web-control-centers-c2/real-integration';
const pgBin='D:/CodexTemp/postgres-17.11-disposable/pgsql/bin';
mkdirSync(scratch,{recursive:true});
assert.ok(existsSync(join(pgBin,'postgres.exe')),'PostgreSQL 17 disposable binaries missing');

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

const listener=createServer();
await new Promise((ok,fail)=>{listener.once('error',fail);listener.listen(0,'127.0.0.1',ok);});
const port=listener.address().port; await new Promise(ok=>listener.close(ok));
const environment={...process.env,TEMP:scratch,TMP:scratch,npm_config_cache:join(scratch,'npm-cache')};
for(const key of Object.keys(environment)) if(/^PG/i.test(key)) delete environment[key];
for(const key of Object.keys(environment)) if(/^(SUPABASE|CLOUDFLARE|GITHUB)/i.test(key)) delete environment[key];
Object.assign(environment,{PGHOST:'127.0.0.1',PGHOSTADDR:'127.0.0.1',PGCONNECT_TIMEOUT:'3',PGSSLMODE:'disable'});
const cluster=mkdtempSync(join(scratch,'c2-real-'));
assert.equal(resolve(dirname(cluster)),resolve(scratch));
assert.ok(basename(cluster).startsWith('c2-real-'));
let started=false,stopped=false,removed=false,failure,checks=0;
function invoke(tool,args,input,allowFailure=false){
  const result=spawnSync(join(pgBin,`${tool}.exe`),args,{input,encoding:'utf8',env:environment,windowsHide:true,timeout:180_000,stdio:tool==='pg_ctl'?'ignore':'pipe'});
  if(!allowFailure) assert.equal(result.status,0,`${tool}: ${result.error?.message??''}\n${result.stderr??result.stdout??''}`);
  return result;
}
const connection=['-X','--no-password','-qAt','-h','127.0.0.1','-p',String(port),'-U','postgres','-d','c2real','-v','ON_ERROR_STOP=1'];
const sql=(source,allow=false)=>invoke('psql',connection,source,allow);
const scalar=source=>sql(source).stdout.trim();
const asRole=(role,source,actor=null,allow=false)=>sql(`begin;set local role ${role};${actor?`select pg_catalog.set_config('request.jwt.claim.sub','${actor}',true);`:''}${source};commit;`,allow);
const roleScalar=(role,source,actor=null)=>asRole(role,source,actor).stdout.trim().split(/\r?\n/).filter(line=>line!==actor).at(-1);
const denied=(role,source,pattern,actor=null)=>{const result=asRole(role,source,actor,true);assert.notEqual(result.status,0);assert.match(result.stderr,new RegExp(pattern,'i'));checks++;};
const startSql=source=>{
  const child=spawn(join(pgBin,'psql.exe'),connection,{env:environment,windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.stdin.end(source);
  const waitFor=async(pattern,timeout=5000)=>{
    const started=Date.now();
    while(!pattern.test(stdout)){
      if(child.exitCode!==null) throw new Error(`psql exited before marker: ${stdout}\n${stderr}`);
      if(Date.now()-started>timeout) throw new Error(`psql marker timeout: ${stdout}\n${stderr}`);
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  };
  const done=new Promise((resolve,reject)=>child.once('error',reject).once('close',code=>resolve({code,stdout,stderr})));
  return {waitFor,done};
};
let serial=0;
const command=()=>`71000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`;
const due="(pg_catalog.clock_timestamp() at time zone 'UTC'+interval '1 day')::timestamp";

try{
  invoke('initdb',['-D',cluster,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8','--no-sync']);
  started=true;
  invoke('pg_ctl',['-D',cluster,'-l',join(cluster,'server.log'),'-o',`-h 127.0.0.1 -p ${port} -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,'-w','-t','30','start']);
  invoke('createdb',['-h','127.0.0.1','-p',String(port),'-U','postgres','c2real']);
  sql(setup);
  sql(read('supabase/migrations/20261102065812_web_control_centers_b1_publication_drafts.sql'));
  sql(read('supabase/migrations/20261107053930_web_control_centers_b1_qa_c3_draft_list_recovery.sql'));
  // Existing B2 disposable-only doubles; this proof is for the SQL predecessor chain, not live cron.
  sql(read('tests/fixtures/web-control-centers-b2-cron-stubs.sql'));
  sql(read('supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'));
  sql(streamSetup);
  sql(read(c1Path));
  sql('create table private.content_safety_scans(id uuid primary key default gen_random_uuid())');
  sql(read(c2Path));

  assert.equal(scalar("select activation_state||':'||publication_boundary_enabled::text from private.publication_reel_schedule_policy"),'not_proven:false'); checks++;
  assert.equal(scalar("select has_function_privilege('service_role','public.prepare_publication_schedule_b2_core_v1(uuid,bigint,uuid)','execute')"),'f');
  assert.equal(scalar("select has_function_privilege('service_role','public.publish_publication_schedule_b2_core_v1(uuid,bigint,uuid)','execute')"),'f');
  assert.equal(scalar("select has_function_privilege('service_role','private.execute_publication_schedule_command_b2_core_v1(text,uuid,bigint,uuid,timestamp without time zone,text,integer)','execute')"),'f'); checks++;

  // Real B1/B2 owner commands remain functional for photo and carousel.
  sql("update public.media_assets set size_bytes=123,etag=repeat('a',32) where visibility='private'");
  assert.equal(scalar(`select owner_id||':'||provider||':'||media_kind||':'||purpose||':'||visibility||':'||status||':'||coalesce(public_url,'null') from public.media_assets where id='${privateAssets[0]}'`),`${owner}:r2:image:post_image:private:ready:null`); checks++;
  scalar(`select private.require_publication_asset_set_v1('${owner}','photo',array['${privateAssets[0]}'::uuid],'private')`); checks++;
  const photo=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','photo','photo','Sin musica','{}',array['${privateAssets[0]}'::uuid])`,owner));
  const photoSchedule=JSON.parse(roleScalar('authenticated',`select public.schedule_my_publication_draft_v1('${photo.id}',${photo.revision},'${command()}',${due},'UTC',null)`,owner));
  assert.equal(photoSchedule.state,'scheduled'); checks++;
  sql(`update public.media_assets set purpose='carousel_image' where id in ('${privateAssets[1]}','${privateAssets[2]}')`);
  const carousel=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','carousel','carousel','Sin musica','{}',array['${privateAssets[1]}'::uuid,'${privateAssets[2]}'::uuid])`,owner));
  const carouselSchedule=JSON.parse(roleScalar('authenticated',`select public.schedule_my_publication_draft_v1('${carousel.id}',${carousel.revision},'${command()}',${due},'UTC',null)`,owner));
  assert.equal(carouselSchedule.state,'scheduled'); checks++;
  sql("update private.publication_schedule_policy set public_bucket='public',public_base_url='https://media.example',object_environment='development'");
  sql(`update private.publication_schedules set scheduled_for=clock_timestamp()-interval '1 minute',next_attempt_at=clock_timestamp()-interval '1 minute' where id in('${photoSchedule.id}','${carouselSchedule.id}')`);
  // Current B2 intentionally claims one job per tick. Exercise that real production bound.
  const pendingImageSchedules=new Map([[photoSchedule.id,1],[carouselSchedule.id,2]]);
  for(let tick=0;tick<2;tick++){
    const claims=JSON.parse(roleScalar('service_role',"select coalesce(jsonb_agg(x),'[]'::jsonb) from public.claim_publication_schedules_v1(10) x"));
    assert.equal(claims.length,1);
    const claimed=claims[0],expectedItems=pendingImageSchedules.get(claimed.schedule_id);
    assert.ok(expectedItems);
    pendingImageSchedules.delete(claimed.schedule_id);
    const prepared=JSON.parse(roleScalar('service_role',`select public.prepare_publication_schedule_v1('${claimed.schedule_id}',${claimed.generation},'${claimed.claim_token}')`));
    assert.equal(Object.hasOwn(prepared,'adapter_kind'),false);
    assert.equal(prepared.items.length,expectedItems);
    for(const item of prepared.items){
      sql(`update public.media_assets target set status='ready',etag=source.etag,
        ready_at=clock_timestamp()
        from private.publication_schedule_materializations materialization
        join public.media_assets source on source.id=materialization.source_asset_id
        where materialization.schedule_id='${claimed.schedule_id}'
          and materialization.generation=${claimed.generation}
          and materialization.position=${item.position}
          and target.id=materialization.target_asset_id`);
      const fact=scalar(`select source.size_bytes||':'||source.etag
        from private.publication_schedule_materializations materialization
        join public.media_assets source on source.id=materialization.source_asset_id
        where materialization.schedule_id='${claimed.schedule_id}'
          and materialization.generation=${claimed.generation}
          and materialization.position=${item.position}`).split(':');
      roleScalar('service_role',`select public.confirm_publication_schedule_item_v1(
        '${claimed.schedule_id}',${claimed.generation},'${claimed.claim_token}',${item.position},
        ${fact[0]},'${fact[1]}',repeat('b',64),repeat('b',64)
      )`);
    }
    const published=JSON.parse(roleScalar('service_role',`select public.publish_publication_schedule_v1(
      '${claimed.schedule_id}',${claimed.generation},'${claimed.claim_token}'
    )`));
    assert.equal(published.state,'published');
    checks++;
  }
  assert.equal(pendingImageSchedules.size,0);
  assert.equal(scalar("select count(*) from private.publication_schedules where state='published'"),'2');
  assert.equal(scalar('select count(*) from private.publication_receipts'),'2'); checks++;

  // Real C1 Reel source exists, remains private, and C2 admission is fixed OFF.
  const reel=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','reel','reel','Sin musica','{}','{}'::uuid[])`,owner));
  const reserve=scalar(`select n.nspname||'.'||p.proname from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and pg_catalog.pg_get_function_arguments(p.oid) like '%p_draft_id uuid%' and pg_catalog.pg_get_functiondef(p.oid) like '%publication_draft_video%' and pg_catalog.pg_get_functiondef(p.oid) like '%reserve_stream_upload_asset%' limit 1`);
  assert.match(reserve,/^private\./);
  const reelAsset='81000000-0000-4000-8000-000000000001';
  assert.match(scalar(`select ${reserve}('${owner}','${reel.id}','${reelAsset}','video/mp4',1048576,'draft.mp4',null,1)`),/created|reserved/);
  sql(`update public.video_assets set cloudflare_uid='provider-c2-ready',status='ready',duration_seconds=59,ready_at=clock_timestamp(),provider_status='ready',provider_metadata='{"require_signed_urls":true}' where id='${reelAsset}'`);

  // Real two-session lock proof: the public owner call must wait at the draft
  // gate. It may not lock the draft row first or bypass the fixed-OFF policy.
  const gateSession=startSql(`begin;
    select private.lock_publication_draft_v1('${reel.id}');
    select 'C2_GATE_LOCKED';
    select pg_catalog.pg_sleep(1.2);
    select draft.id from private.publication_drafts draft
      where draft.id='${reel.id}' for update nowait;
    commit;`);
  await gateSession.waitFor(/C2_GATE_LOCKED/);
  const gateStarted=Date.now();
  const gated=asRole('authenticated',`select public.schedule_my_publication_draft_v1(
    '${reel.id}',1,'${command()}',${due},'UTC',null
  )`,owner,true);
  const gateElapsed=Date.now()-gateStarted;
  const gateDone=await gateSession.done;
  assert.equal(gateDone.code,0,`${gateDone.stdout}\n${gateDone.stderr}`);
  assert.notEqual(gated.status,0);
  assert.match(gated.stderr,/publication_reel_schedule_not_proven/i);
  assert.ok(gateElapsed>=700,`owner call bypassed draft gate (${gateElapsed}ms)`);
  checks++;

  // Future activation may only admit a bounded number of active Reel
  // schedules per owner. Prove the helper with real PostgreSQL concurrency:
  // one transaction reserves the fifth slot while retaining the owner gate;
  // a second owner request must wait, then observe the committed slot and
  // fail closed. The current draft remains excluded for retry/reschedule, and
  // an exact immutable command receipt replays without consuming a sixth slot.
  const capacityDrafts=[];
  for(let i=0;i<6;i++){
    capacityDrafts.push(JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1(
      '${command()}','reel','reel','Capacity ${i+1}','{}','{}'::uuid[]
    )`,owner)));
  }
  const capacitySchedules=Array.from({length:5},(_,i)=>
    `94000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
  const capacityPublishCommands=Array.from({length:5},(_,i)=>
    `95000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
  const capacityLocal="timestamp '2035-01-01 12:00:00'";
  const capacityInstant="timestamptz '2035-01-01 12:00:00+00'";
  sql(`begin;
    set local session_replication_role=replica;
    insert into private.publication_schedules(
      id,owner_id,draft_id,draft_revision,publish_command_id,
      request_fingerprint,state,revision,generation,scheduled_for,
      timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at
    ) values
      ('${capacitySchedules[0]}','${owner}','${capacityDrafts[0].id}',1,'${capacityPublishCommands[0]}',repeat('1',64),'scheduled',1,1,${capacityInstant},'UTC',${capacityLocal},0,5,${capacityInstant}),
      ('${capacitySchedules[1]}','${owner}','${capacityDrafts[1].id}',1,'${capacityPublishCommands[1]}',repeat('2',64),'scheduled',1,1,${capacityInstant},'UTC',${capacityLocal},0,5,${capacityInstant}),
      ('${capacitySchedules[2]}','${owner}','${capacityDrafts[2].id}',1,'${capacityPublishCommands[2]}',repeat('3',64),'scheduled',1,1,${capacityInstant},'UTC',${capacityLocal},0,5,${capacityInstant}),
      ('${capacitySchedules[3]}','${owner}','${capacityDrafts[3].id}',1,'${capacityPublishCommands[3]}',repeat('4',64),'scheduled',1,1,${capacityInstant},'UTC',${capacityLocal},0,5,${capacityInstant});
    commit;`);

  const capacitySession=startSql(`begin;
    select private.require_publication_reel_schedule_capacity_v1(
      '${owner}','${capacityDrafts[4].id}'
    );
    set local session_replication_role=replica;
    insert into private.publication_schedules(
      id,owner_id,draft_id,draft_revision,publish_command_id,
      request_fingerprint,state,revision,generation,scheduled_for,
      timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at
    ) values(
      '${capacitySchedules[4]}','${owner}','${capacityDrafts[4].id}',1,
      '${capacityPublishCommands[4]}',repeat('5',64),'scheduled',1,1,
      ${capacityInstant},'UTC',${capacityLocal},0,5,${capacityInstant}
    );
    select 'C2_OWNER_CAPACITY_SLOT_HELD';
    select pg_catalog.pg_sleep(1.2);
    commit;`);
  await capacitySession.waitFor(/C2_OWNER_CAPACITY_SLOT_HELD/);
  const capacityStarted=Date.now();
  const capacityRace=sql(`select private.require_publication_reel_schedule_capacity_v1(
    '${owner}','${capacityDrafts[5].id}'
  )`,true);
  const capacityElapsed=Date.now()-capacityStarted;
  const capacityDone=await capacitySession.done;
  assert.equal(capacityDone.code,0,`${capacityDone.stdout}\n${capacityDone.stderr}`);
  assert.notEqual(capacityRace.status,0);
  assert.match(capacityRace.stderr,/publication_reel_schedule_limit/i);
  assert.ok(capacityElapsed>=700,`owner capacity check bypassed owner gate (${capacityElapsed}ms)`);
  checks++;

  assert.equal(scalar(`select pg_catalog.count(*) from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where schedule.owner_id='${owner}' and draft.kind='reel'
      and schedule.state in('scheduled','claimed','materializing','publishing','retryable_failed','reconcile_pending')`),'5');
  checks++;
  sql(`select private.require_publication_reel_schedule_capacity_v1(
    '${owner}','${capacityDrafts[4].id}'
  )`);
  checks++;

  const replayCommand='96000000-0000-4000-8000-000000000001';
  sql(`insert into private.publication_schedule_commands(
      owner_id,command_id,schedule_id,operation,fingerprint,result
    )
    select '${owner}','${replayCommand}',schedule.id,'schedule',
      pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
        pg_catalog.jsonb_build_object(
          'operation','schedule','target_id','${capacityDrafts[4].id}'::uuid,
          'expected_revision',1,
          'local_scheduled_at',pg_catalog.to_char(${capacityLocal},'YYYY-MM-DD\"T\"HH24:MI:SS.US'),
          'timezone_name','UTC','utc_offset_minutes',null
        )::text,'UTF8'),'sha256'),'hex'),
      private.publication_schedule_json_v1(schedule)
    from private.publication_schedules schedule
    where schedule.id='${capacitySchedules[4]}'`);
  const slotsBeforeReplay=scalar(`select pg_catalog.count(*) from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where schedule.owner_id='${owner}' and draft.kind='reel'
      and schedule.state in('scheduled','claimed','materializing','publishing','retryable_failed','reconcile_pending')`);
  const capacityReplay=JSON.parse(roleScalar('authenticated',`select public.schedule_my_publication_draft_v1(
    '${capacityDrafts[4].id}',1,'${replayCommand}',${capacityLocal},'UTC',null
  )`,owner));
  assert.equal(capacityReplay.id,capacitySchedules[4]);
  assert.equal(capacityReplay.state,'scheduled');
  checks++;
  assert.equal(scalar(`select pg_catalog.count(*) from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where schedule.owner_id='${owner}' and draft.kind='reel'
      and schedule.state in('scheduled','claimed','materializing','publishing','retryable_failed','reconcile_pending')`),slotsBeforeReplay);
  checks++;

  const before=scalar(`select (select count(*) from private.publication_schedules)||':'||(select count(*) from public.videos)||':'||(select count(*) from private.publication_receipts)||':'||(select count(*) from private.content_safety_scans)`);
  denied('authenticated',`select public.schedule_my_publication_draft_v1('${reel.id}',1,'${command()}',${due},'UTC',null)`,'publication_reel_schedule_not_proven',owner);
  assert.equal(scalar(`select (select count(*) from private.publication_schedules)||':'||(select count(*) from public.videos)||':'||(select count(*) from private.publication_receipts)||':'||(select count(*) from private.content_safety_scans)`),before); checks++;
  assert.equal(scalar(`select purpose||':'||visibility||':'||(provider_metadata->>'require_signed_urls') from public.video_assets where id='${reelAsset}'`),'publication_draft_video:private:true'); checks++;

  // A synthetic future claim can exercise the journal/retention guards without
  // creating an activation switch or weakening the production policy row.
  const syntheticSchedule='91000000-0000-4000-8000-000000000001';
  const claimToken='92000000-0000-4000-8000-000000000001';
  const operation='93000000-0000-4000-8000-000000000001';
  sql(`alter table private.publication_schedules disable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedules(id,owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,state,revision,generation,scheduled_for,timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at,claim_token,claim_expires_at)
    values('${syntheticSchedule}','${owner}','${reel.id}',1,'${command()}',repeat('a',64),'claimed',1,1,clock_timestamp(),'UTC',clock_timestamp() at time zone 'UTC',1,5,clock_timestamp(),'${claimToken}',clock_timestamp()+interval '2 minutes');
    alter table private.publication_schedules enable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedule_stream_operations(operation_id,schedule_id,generation,source_asset_id,source_generation,source_fingerprint,state,claim_token_hash)
    select '${operation}','${syntheticSchedule}',1,'${reelAsset}',1,private.publication_reel_source_fingerprint_v1('${reel.id}',asset),'reserved',encode(extensions.digest(convert_to('${claimToken}','UTF8'),'sha256'),'hex') from public.video_assets asset where asset.id='${reelAsset}'`);
  assert.equal(scalar(`begin;
    update public.video_assets set duration_seconds=58 where id='${reelAsset}';
    select (private.require_publication_reel_source_v1(
      '${owner}','${reel.id}','${syntheticSchedule}',1
    )->>'source_fingerprint')<>(select source_fingerprint
      from private.publication_schedule_stream_operations where operation_id='${operation}');
    rollback;`),'t'); checks++;
  denied('service_role',`select public.begin_publication_schedule_stream_operation_v1('${syntheticSchedule}',1,'${claimToken}')`,'publication_reel_schedule_not_proven');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${operation}'`),'reserved'); checks++;
  scalar(`select private.transition_publication_schedule_stream_operation_v1('${operation}',array['reserved'],'external_pending')`);
  denied('service_role',`select public.fail_publication_schedule_v1(
    '${syntheticSchedule}',1,'92000000-0000-4000-8000-000000000099',
    'provider_unavailable',true
  )`,'publication_schedule_fence_invalid');
  assert.equal(scalar(`select state||':'||(select state from private.publication_schedules where id='${syntheticSchedule}')
    from private.publication_schedule_stream_operations where operation_id='${operation}'`),'external_pending:claimed'); checks++;
  const failed=JSON.parse(roleScalar('service_role',`select public.fail_publication_schedule_v1('${syntheticSchedule}',1,'${claimToken}','provider_unavailable',true)`));
  assert.equal(failed.state,'reconcile_pending'); assert.equal(failed.retryable,false);
  assert.equal(scalar(`select state||':'||retryable::text from private.publication_schedules where id='${syntheticSchedule}'`),'reconcile_pending:false'); checks++;
  sql(`update private.publication_schedules set state='claimed',claim_token='${claimToken}',claim_expires_at=clock_timestamp()-interval '1 minute' where id='${syntheticSchedule}'`);
  const reconciled=JSON.parse(roleScalar('service_role','select public.reconcile_publication_schedules_v1(10)'));
  assert.ok(reconciled.recovered>=1);
  assert.equal(scalar(`select state from private.publication_schedules where id='${syntheticSchedule}'`),'reconcile_pending');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${operation}'`),'reconcile_pending'); checks++;
  const cancelRevision=scalar(`select revision from private.publication_schedules where id='${syntheticSchedule}'`);
  const cancelled=JSON.parse(roleScalar('authenticated',`select public.cancel_my_publication_schedule_v1('${syntheticSchedule}',${cancelRevision},'${command()}')`,owner));
  assert.equal(cancelled.state,'cancelled');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${operation}'`),'reconcile_pending'); checks++;
  const reconcileClaims=JSON.parse(roleScalar('service_role',"select coalesce(jsonb_agg(x),'[]'::jsonb) from public.claim_publication_schedule_stream_reconciliations_v1(10) x"));
  const reconcileClaim=reconcileClaims.find(item=>item.operation_id===operation); assert.ok(reconcileClaim);
  const reconcileFirst=JSON.parse(roleScalar('service_role',`select public.reconcile_publication_schedule_stream_operation_v1(
    '${operation}','${reconcileClaim.reconcile_token}','${reconcileClaim.provider_reference}',true
  )`));
  const reconcileEvents=scalar(`select count(*) from private.publication_schedule_stream_events where operation_id='${operation}'`);
  const reconcileReplay=JSON.parse(roleScalar('service_role',`select public.reconcile_publication_schedule_stream_operation_v1(
    '${operation}','${reconcileClaim.reconcile_token}','${reconcileClaim.provider_reference}',true
  )`));
  assert.deepEqual(reconcileReplay,reconcileFirst);
  assert.equal(scalar(`select count(*) from private.publication_schedule_stream_events where operation_id='${operation}'`),reconcileEvents);
  assert.equal(scalar(`select count(*) from private.publication_schedule_stream_reconcile_receipts where operation_id='${operation}'`),'1');
  const receiptMutation=sql(`update private.publication_schedule_stream_reconcile_receipts
    set result='{}'::jsonb where operation_id='${operation}'`,true);
  assert.notEqual(receiptMutation.status,0);
  assert.match(receiptMutation.stderr,/publication_schedule_audit_immutable/i);
  denied('service_role',`select public.reconcile_publication_schedule_stream_operation_v1(
    '${operation}','${reconcileClaim.reconcile_token}','${reconcileClaim.provider_reference}',false
  )`,'publication_schedule_command_conflict'); checks++;
  const unlink=sql(`delete from public.video_asset_links where asset_id='${reelAsset}'`,true);
  assert.notEqual(unlink.status,0); assert.match(unlink.stderr,/publication_reel_schedule_asset_in_use/); checks++;
  assert.equal(scalar(`select count(*) from public.video_asset_links where asset_id='${reelAsset}' and entity_type='publication_draft'`),'1');
  assert.equal(scalar(`select private.schedule_video_asset_deletion_v1('${reelAsset}','${owner}','publication_draft_video')`),'linked'); checks++;

  // A retryable pre-boundary failure retains reserved. B2's same-generation
  // retry can then issue a fresh claim; a terminal result alone abandons it.
  const retryReel=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','reel','retry reel','Sin musica','{}','{}'::uuid[])`,owner));
  const retryAsset='81000000-0000-4000-8000-000000000003';
  const retrySchedule='91000000-0000-4000-8000-000000000003';
  const retryOperation='93000000-0000-4000-8000-000000000003';
  const retryToken='92000000-0000-4000-8000-000000000003';
  assert.match(scalar(`select ${reserve}('${owner}','${retryReel.id}','${retryAsset}','video/mp4',1048576,'retry.mp4',null,1)`),/created|reserved/);
  sql(`update public.video_assets set cloudflare_uid='provider-c2-retry',status='ready',duration_seconds=20,
    ready_at=clock_timestamp(),provider_status='ready',provider_metadata='{"require_signed_urls":true}'
    where id='${retryAsset}';
    alter table private.publication_schedules disable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedules(id,owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,state,revision,generation,scheduled_for,timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at,claim_token,claim_expires_at)
    values('${retrySchedule}','${owner}','${retryReel.id}',1,'${command()}',repeat('d',64),'claimed',1,1,clock_timestamp()-interval '2 minutes','UTC',clock_timestamp() at time zone 'UTC',1,5,clock_timestamp()-interval '2 minutes','${retryToken}',clock_timestamp()+interval '2 minutes');
    alter table private.publication_schedules enable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedule_stream_operations(operation_id,schedule_id,generation,source_asset_id,source_generation,source_fingerprint,state,claim_token_hash)
    select '${retryOperation}','${retrySchedule}',1,'${retryAsset}',1,
      private.publication_reel_source_fingerprint_v1('${retryReel.id}',asset),'reserved',
      encode(extensions.digest(convert_to('${retryToken}','UTF8'),'sha256'),'hex')
    from public.video_assets asset where asset.id='${retryAsset}'`);
  const retryable=JSON.parse(roleScalar('service_role',`select public.fail_publication_schedule_v1(
    '${retrySchedule}',1,'${retryToken}','provider_unavailable',true
  )`));
  assert.equal(retryable.state,'retryable_failed');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${retryOperation}'`),'reserved'); checks++;
  // C2 is intentionally non-activatable and the image-only B2 owner core is
  // not modeled as a Reel activation path. The disposable fixture advances
  // only the local retryable schedule state to prove same-generation journal
  // adoption through the real public claim/fail wrappers.
  sql(`update private.publication_schedules set state='scheduled',revision=revision+1,
    claim_token=null,claim_expires_at=null,retryable=false,last_error_code=null,
    next_attempt_at=clock_timestamp()-interval '1 second'
    where id='${retrySchedule}' and state='retryable_failed'`);
  const retryClaims=JSON.parse(roleScalar('service_role',"select coalesce(jsonb_agg(x),'[]'::jsonb) from public.claim_publication_schedules_v1(10) x"));
  const retryClaim=retryClaims.find(item=>item.schedule_id===retrySchedule); assert.ok(retryClaim);
  assert.equal(retryClaim.generation,1);
  assert.notEqual(retryClaim.claim_token,retryToken);
  const terminal=JSON.parse(roleScalar('service_role',`select public.fail_publication_schedule_v1(
    '${retrySchedule}',1,'${retryClaim.claim_token}','integrity_failed',false
  )`));
  assert.equal(terminal.state,'terminal_failed');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${retryOperation}'`),'abandoned'); checks++;

  // Lease recovery reaches the unchanged B2 retry decision before touching the
  // reservation and therefore remains adoptable on the same generation.
  const leaseReel=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','reel','lease reel','Sin musica','{}','{}'::uuid[])`,owner));
  const leaseAsset='81000000-0000-4000-8000-000000000004';
  const leaseSchedule='91000000-0000-4000-8000-000000000004';
  const leaseOperation='93000000-0000-4000-8000-000000000004';
  const leaseToken='92000000-0000-4000-8000-000000000004';
  assert.match(scalar(`select ${reserve}('${owner}','${leaseReel.id}','${leaseAsset}','video/mp4',1048576,'lease.mp4',null,1)`),/created|reserved/);
  sql(`update public.video_assets set cloudflare_uid='provider-c2-lease',status='ready',duration_seconds=20,
    ready_at=clock_timestamp(),provider_status='ready',provider_metadata='{"require_signed_urls":true}'
    where id='${leaseAsset}';
    alter table private.publication_schedules disable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedules(id,owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,state,revision,generation,scheduled_for,timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at,claim_token,claim_expires_at)
    values('${leaseSchedule}','${owner}','${leaseReel.id}',1,'${command()}',repeat('e',64),'claimed',1,1,clock_timestamp()-interval '2 minutes','UTC',clock_timestamp() at time zone 'UTC',1,5,clock_timestamp()-interval '2 minutes','${leaseToken}',clock_timestamp()-interval '1 minute');
    alter table private.publication_schedules enable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedule_stream_operations(operation_id,schedule_id,generation,source_asset_id,source_generation,source_fingerprint,state,claim_token_hash)
    select '${leaseOperation}','${leaseSchedule}',1,'${leaseAsset}',1,
      private.publication_reel_source_fingerprint_v1('${leaseReel.id}',asset),'reserved',
      encode(extensions.digest(convert_to('${leaseToken}','UTF8'),'sha256'),'hex')
    from public.video_assets asset where asset.id='${leaseAsset}'`);
  roleScalar('service_role','select public.reconcile_publication_schedules_v1(10)');
  assert.equal(scalar(`select state||':'||retryable::text from private.publication_schedules where id='${leaseSchedule}'`),'retryable_failed:true');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${leaseOperation}'`),'reserved');
  roleScalar('service_role','select public.reconcile_publication_schedules_v1(10)');
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${leaseOperation}'`),'reserved'); checks++;

  // Cancellation before external authorization releases only that provably
  // pre-mutation reservation; the source link remains private and editable.
  const reel2=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','reel','cancel reel','Sin musica','{}','{}'::uuid[])`,owner));
  const reelAsset2='81000000-0000-4000-8000-000000000002';
  assert.match(scalar(`select ${reserve}('${owner}','${reel2.id}','${reelAsset2}','video/mp4',1048576,'cancel.mp4',null,1)`),/created|reserved/);
  sql(`update public.video_assets set cloudflare_uid='provider-c2-cancel',status='ready',duration_seconds=30,ready_at=clock_timestamp(),provider_status='ready',provider_metadata='{"require_signed_urls":true}' where id='${reelAsset2}'`);
  const cancelledSchedule='91000000-0000-4000-8000-000000000002';
  const cancelledOperation='93000000-0000-4000-8000-000000000002';
  sql(`alter table private.publication_schedules disable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedules(id,owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,state,revision,generation,scheduled_for,timezone_name,local_scheduled_at,attempt_count,max_attempts,next_attempt_at)
    values('${cancelledSchedule}','${owner}','${reel2.id}',1,'${command()}',repeat('b',64),'scheduled',1,1,clock_timestamp(),'UTC',clock_timestamp() at time zone 'UTC',0,5,clock_timestamp());
    alter table private.publication_schedules enable trigger publication_schedules_guard_draft_kind_c1;
    insert into private.publication_schedule_stream_operations(operation_id,schedule_id,generation,source_asset_id,source_generation,source_fingerprint,state,claim_token_hash)
    select '${cancelledOperation}','${cancelledSchedule}',1,'${reelAsset2}',1,private.publication_reel_source_fingerprint_v1('${reel2.id}',asset),'reserved',repeat('c',64) from public.video_assets asset where asset.id='${reelAsset2}'`);
  const safeCancelCommand=command();
  const safeCancel=JSON.parse(roleScalar('authenticated',`select public.cancel_my_publication_schedule_v1('${cancelledSchedule}',1,'${safeCancelCommand}')`,owner));
  assert.equal(safeCancel.state,'cancelled');
  const safeCancelReplay=JSON.parse(roleScalar('authenticated',`select public.cancel_my_publication_schedule_v1('${cancelledSchedule}',1,'${safeCancelCommand}')`,owner));
  assert.deepEqual(safeCancelReplay,safeCancel);
  assert.equal(scalar(`select state from private.publication_schedule_stream_operations where operation_id='${cancelledOperation}'`),'abandoned');
  sql(`begin;delete from public.video_asset_links where asset_id='${reelAsset2}';rollback;`); checks++;
  assert.equal(scalar(`select count(*) from public.videos`),'2');
  assert.equal(scalar(`select count(*) from private.publication_receipts`),'2');
  assert.equal(scalar(`select count(*) from private.content_safety_scans`),'0'); checks++;

  // Legacy mobile lists must never encounter an unsupported Reel kind or
  // schedule state; the opt-in v2 views reuse the same owner projections.
  sql(read(oneMigration('_web_control_centers_creator_read_compatibility.sql')));
  const legacyPhoto=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','photo','compat photo','Sin musica','{}',array['${privateAssets[3]}'::uuid])`,owner));
  const foreignPhoto=JSON.parse(roleScalar('authenticated',`select public.create_my_publication_draft_v1('${command()}','photo','owner B','Sin musica','{}',array['${privateAssets[4]}'::uuid])`,otherOwner));
  const legacySchedule=JSON.parse(roleScalar('authenticated',`select public.schedule_my_publication_draft_v1('${legacyPhoto.id}',${legacyPhoto.revision},'${command()}',${due},'UTC',null)`,owner));
  const foreignSchedule=JSON.parse(roleScalar('authenticated',`select public.schedule_my_publication_draft_v1('${foreignPhoto.id}',${foreignPhoto.revision},'${command()}',${due},'UTC',null)`,otherOwner));
  const list=(actor,fn,args='50,null,null')=>JSON.parse(roleScalar('authenticated',`select coalesce(jsonb_agg(item),'[]'::jsonb) from public.${fn}(${args}) item`,actor));
  const v1Drafts=list(owner,'list_my_publication_drafts_v1');
  const v2Drafts=list(owner,'list_my_publication_drafts_v2');
  assert.deepEqual(v1Drafts.map(item=>item.id),[legacyPhoto.id]);
  assert.ok(v2Drafts.some(item=>item.kind==='reel'&&item.id===reel2.id));
  assert.ok(v2Drafts.some(item=>item.id===legacyPhoto.id));
  assert.ok(!v2Drafts.some(item=>item.id===foreignPhoto.id));
  assert.deepEqual(list(otherOwner,'list_my_publication_drafts_v2').map(item=>item.id),[foreignPhoto.id]); checks++;
  const first=list(owner,'list_my_publication_drafts_v2','1,null,null')[0];
  assert.ok(first);
  const next=list(owner,'list_my_publication_drafts_v2',`50,'${first.updated_at}'::timestamptz,'${first.id}'::uuid`);
  assert.ok(next.length>0&&!next.some(item=>item.id===first.id)); checks++;
  const oldSchedules=list(owner,'list_my_publication_schedules_v1');
  const newSchedules=list(owner,'list_my_publication_schedules_v2');
  assert.ok(oldSchedules.some(item=>item.id===legacySchedule.id));
  assert.ok(!oldSchedules.some(item=>item.id===cancelledSchedule));
  assert.ok(newSchedules.some(item=>item.id===cancelledSchedule));
  assert.ok(newSchedules.some(item=>item.id===legacySchedule.id));
  assert.ok(!newSchedules.some(item=>item.id===foreignSchedule.id));
  assert.deepEqual(list(otherOwner,'list_my_publication_schedules_v2').map(item=>item.id),[foreignSchedule.id]); checks++;
  denied('anon','select public.list_my_publication_drafts_v2()','permission denied');
  denied('service_role','select public.list_my_publication_schedules_v2()','permission denied');
  denied('authenticated','select private.list_my_publication_drafts_projection_v2(20,null,null,true)','permission denied',owner);
}catch(error){failure=error;}finally{
  if(started){const stop=invoke('pg_ctl',['-D',cluster,'-m','immediate','-w','-t','30','stop'],undefined,true);stopped=stop.status===0;}
  try{rmSync(cluster,{recursive:true,force:true,maxRetries:4,retryDelay:250});removed=!existsSync(cluster);}catch{}
}
if(failure) throw failure;
assert.equal(stopped,true,'disposable server must stop');
assert.equal(removed,true,'disposable directory must be removed');
console.log(`C2_REAL_INTEGRATION_DISPOSABLE_PASS ${JSON.stringify({checks,serverStopped:stopped,directoryRemoved:removed})}`);
