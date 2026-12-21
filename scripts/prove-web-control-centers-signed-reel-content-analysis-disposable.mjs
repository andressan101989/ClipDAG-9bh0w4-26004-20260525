// Isolated PostgreSQL contract proof for the signed Reel analysis successor.
// The fixture supplies explicit receipt-authority results and stub existing external
// reconciliation consumers; no production URL, data or credential is accepted.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const repo=resolve(import.meta.dirname,'..');
const scratch='D:/CodexTemp/web-control-centers-signed-reel-analysis';
const pgBin='D:/CodexTemp/postgres-17.11-disposable/pgsql/bin';
const sourceNames=readdirSync(join(repo,'supabase/migrations')).filter(name=>name.endsWith('_web_control_centers_signed_reel_content_analysis.sql'));
assert.equal(sourceNames.length,1);
assert.ok(existsSync(join(pgBin,'postgres.exe')));
mkdirSync(scratch,{recursive:true});
const cluster=mkdtempSync(join(scratch,'cluster-'));
const socket=createServer();await new Promise((resolve,reject)=>socket.once('error',reject).listen(0,'127.0.0.1',resolve));
const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
const environment={...process.env,TEMP:scratch,TMP:scratch};
for(const key of Object.keys(environment))if(/^(PG|SUPABASE|CLOUDFLARE|GITHUB)/i.test(key))delete environment[key];
Object.assign(environment,{PGHOST:'127.0.0.1',PGHOSTADDR:'127.0.0.1',PGCONNECT_TIMEOUT:'3',PGSSLMODE:'disable'});
const psqlArgs=['-h','127.0.0.1','-p',String(port),'-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'];
const run=(tool,args,source)=> {
  const output=spawnSync(join(pgBin,tool+'.exe'),args,{input:source,encoding:'utf8',timeout:60000,windowsHide:true,maxBuffer:1024*1024,env:environment,stdio:tool==='pg_ctl'?'ignore':'pipe'});
  if(output.error||output.status!==0)throw Error(tool+' failed: '+(output.error?.message??output.stderr));
  return (output.stdout??'').trim();
};
const sql=source=>run('psql',psqlArgs,source);
const file=path=>readFileSync(join(repo,path),'utf8');
const id=(type,n)=>type+'0000000-0000-4000-8000-'+String(n).padStart(12,'0');
const owner=id('a',1),posts=[1,2,3,4].map(n=>id('b',n)),assets=[1,2,3,4,5].map(n=>id('c',n));
const uid=n=>String(n).repeat(32);
const scalar=source=>sql(source);
let checks=0,started=false;
const expect=(value,expected)=>{assert.equal(value,expected);checks++;};
const throws=source=>{assert.throws(()=>sql(source),/psql failed/);checks++;};

try {
  run('initdb',['-D',cluster,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8','--no-sync']);
  started=true;
  run('pg_ctl',['-D',cluster,'-l',join(cluster,'server.log'),'-o','-h 127.0.0.1 -p '+port+' -c fsync=off -c synchronous_commit=off -c full_page_writes=off','-w','-t','30','start']);
  sql(file('tests/fixtures/web-control-centers-signed-reel-content-analysis-disposable.sql'));
  const envSql=file('supabase/migrations/'+sourceNames[0]);
  sql(envSql);
  sql("insert into public.video_assets(id,owner_id,provider,status,visibility,cloudflare_uid,provider_metadata,purpose,mime_type,duration_seconds) values "+
    assets.map((a,i)=>"('"+a+"','"+owner+"','cloudflare_stream','ready','"+(i===2||i===3?'public':'private')+"','"+uid(i+1)+"','{\"require_signed_urls\":true}','"+(i===2?'feed_video':i===4?'creator_premium_video':'publication_draft_video')+"','video/mp4',20)").join(',')+";");
  sql("insert into public.video_asset_links(asset_id,entity_type,entity_id,owner_id,slot,position) values "+
    posts.map((p,i)=>"('"+assets[i]+"','video_post','"+p+"','"+owner+"','video',0)").join(',')+";");
  sql("insert into private.creator_premium_contents values ('"+id('b',5)+"','"+owner+"','video'); insert into public.video_asset_links(asset_id,entity_type,entity_id,owner_id,slot,position) values ('"+assets[4]+"','creator_premium_content','"+id('b',5)+"','"+owner+"','original',0);");
  sql("insert into private.fixture_committed_reels values ('"+posts[0]+"','"+assets[0]+"');");
  for(const type of ['audio','visual']){
    const field=type==='audio'?'source_asset_id':'video_asset_id';
    expect(scalar("select private.content_safety_"+type+"_source('video','"+posts[0]+"')->>'"+field+"'"),assets[0]);
    expect(scalar("select private.content_safety_"+type+"_source('video','"+posts[1]+"')->>'kind'"),'not_configured');
    expect(scalar("select private.content_safety_"+type+"_source('video','"+posts[2]+"')->>'"+field+"'"),assets[2]);
    expect(scalar("select private.content_safety_"+type+"_source('video','"+posts[3]+"')->>'kind'"),'not_configured');
    expect(scalar("select private.content_safety_"+type+"_source('creator_premium','"+id('b',5)+"')->>'"+field+"'"),assets[4]);
  }
  const permitted="select public.is_committed_signed_reel_source_v1('"+posts[0]+"','"+assets[0]+"','"+uid(1)+"')";
  expect(scalar("select has_function_privilege('authenticated','public.is_committed_signed_reel_source_v1(uuid,uuid,text)','execute')"),'f');
  expect(scalar("select has_function_privilege('service_role','private.reconcile_committed_signed_reel_analysis_v1(uuid)','execute')"),'f');
  throws('set role authenticated;'+permitted);
  expect(scalar("set role service_role;set request.jwt.claim.role='service_role';"+permitted),'t');
  throws("set role service_role;set request.jwt.claim.role='service_role';select public.is_committed_signed_reel_source_v1('"+posts[1]+"','"+assets[1]+"','"+uid(2)+"')");
  throws("set role service_role;set request.jwt.claim.role='service_role';select public.is_committed_signed_reel_source_v1('"+posts[0]+"','"+assets[0]+"','"+uid(2)+"')");
  expect(scalar("set role service_role;set request.jwt.claim.role='service_role';select public.is_committed_signed_reel_source_v1('"+posts[2]+"','"+assets[2]+"','"+uid(3)+"')"),'f');
  // Initial video insert scan had no canonical linked source yet.
  sql("insert into private.content_safety_scans(target_type,target_id) values ('video','"+posts[0]+"');");
  scalar("select private.reconcile_committed_signed_reel_analysis_v1('"+posts[0]+"')");
  expect(scalar("select audio_status||':'||visual_status from private.content_safety_scans where target_id='"+posts[0]+"'"),'not_configured:not_configured');
  expect(scalar("select count(*) from private.fixture_reconcile_calls where kind='visual'"),'0');
  sql("insert into private.content_safety_audio_transcripts values (gen_random_uuid());insert into private.content_safety_visual_analyses values (gen_random_uuid());");
  scalar("select private.reconcile_committed_signed_reel_analysis_v1('"+posts[0]+"')");
  expect(scalar("select audio_status||':'||visual_status from private.content_safety_scans where target_id='"+posts[0]+"'"),'pending:pending');
  expect(scalar("select count(*) from private.fixture_reconcile_calls where kind='visual' and post_id='"+posts[0]+"'"),'1');
  // Inject stale worker claims in the fixture; they cannot mint a signed route.
  sql("insert into private.content_safety_scans(target_type,target_id,audio_status,audio_source_asset_id,visual_status,visual_source_kind,visual_video_asset_id) values "+
    [1,2,3].map(i=>"('video','"+posts[i]+"','pending','"+assets[i]+"','pending','eligible_stream_video','"+assets[i]+"')").join(',')+";");
  const audioClaim="select private.claim_content_safety_audio_scans_b1_core(1)";
  const visualClaim="select private.claim_content_safety_visual_scans_for_prompts_b1_core(1,array['visual-safety-v1']::text[])";
  for(const claim of [audioClaim,visualClaim]){
    const signed=JSON.parse(scalar(claim));assert.equal(signed.length,1);assert.equal(signed[0].signed_reel,true);assert.equal(signed[0].target_id,posts[0]);checks++;
    const legacy=JSON.parse(scalar(claim));assert.equal(legacy.length,1);assert.equal(legacy[0].target_id,posts[2]);assert.ok(!Object.hasOwn(legacy[0],'signed_reel'));checks++;
    expect(scalar(claim),'[]');
  }
  sql("delete from private.fixture_committed_reels where post_id='"+posts[0]+"'");
  throws("set role service_role;set request.jwt.claim.role='service_role';"+permitted);
  expect(scalar("select private.content_safety_visual_source('video','"+posts[0]+"')->>'kind'"),'not_configured');
  throws("select private.reconcile_committed_signed_reel_analysis_v1('"+posts[0]+"')");
  console.log(JSON.stringify({result:'PASS',checks,fixture:'postgres-17: real successor SQL / isolated committed-link and consumer fixtures',productionCalls:0}));
} finally {
  if(started)run('pg_ctl',['-D',cluster,'-w','-t','30','stop','-m','fast']);
  const real=realpathSync(cluster),parent=realpathSync(scratch);
  if(resolve(real,'..')===parent && real.slice(parent.length+1).startsWith('cluster-'))rmSync(cluster,{recursive:true,force:true});
}
