// Real predecessor-chain proof for WEB-CONTROL-CENTERS-C2.
// Applies the actual B1, B2, C1 and C2 migrations to loopback PostgreSQL 17.
// It accepts no project URL or production credential and removes its cluster.
import assert from 'node:assert/strict';
import { proveSignedReelCandidate } from './prove-web-control-centers-signed-reel-candidate.mjs';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';

const repo=resolve(import.meta.dirname,'..');
const scratch='D:/CodexTemp/web-control-centers-signed-reel-candidate/real-integration';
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
const cluster=mkdtempSync(join(scratch,'signed-reel-'));
assert.equal(resolve(dirname(cluster)),resolve(scratch));
assert.ok(basename(cluster).startsWith('signed-reel-'));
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
  checks+=proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner});
}catch(error){failure=error;}finally{
  if(started){const stop=invoke('pg_ctl',['-D',cluster,'-m','immediate','-w','-t','30','stop'],undefined,true);stopped=stop.status===0;}
  try{rmSync(cluster,{recursive:true,force:true,maxRetries:4,retryDelay:250});removed=!existsSync(cluster);}catch{}
}
if(failure) throw failure;
assert.equal(stopped,true,'disposable server must stop');
assert.equal(removed,true,'disposable directory must be removed');
console.log(`SIGNED_REEL_CANDIDATE_DISPOSABLE_PASS ${JSON.stringify({checks,serverStopped:stopped,directoryRemoved:removed})}`);
