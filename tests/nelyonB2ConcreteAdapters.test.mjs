import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import * as implementation from '../scripts/nelyon-b2-explicit-connection.mjs';
import {createHermeticMigrationWorkspace} from '../scripts/nelyon-b2-hermetic-workspace.mjs';
const ref='aewwdlvbwpczqyvkwvvj';
const poolerHost='aws-0-us-east-1.pooler.supabase.com';
const request=()=>({url:'https://api.supabase.com/v1/projects/aewwdlvbwpczqyvkwvvj/cli/login-role',method:'POST',redirect:'error',timeoutMs:15000,headers:{Authorization:'Bearer test-token'},body:{read_only:false}});
const poolerRequest=()=>({url:`https://api.supabase.com/v1/projects/${ref}/config/database/pooler`,method:'GET',redirect:'error',timeoutMs:15000,headers:{Authorization:'Bearer test-token'}});
const banListRequest=()=>({url:`https://api.supabase.com/v1/projects/${ref}/network-bans/retrieve`,method:'POST',redirect:'error',timeoutMs:15000,headers:{Authorization:'Bearer test-token'}});
const unbanRequest=()=>({url:`https://api.supabase.com/v1/projects/${ref}/network-bans`,method:'DELETE',redirect:'error',timeoutMs:15000,headers:{Authorization:'Bearer test-token'},body:{ipv4_addresses:[],requester_ip:true}});
const poolerConfig=()=>{const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;return [{identifier:'primary-fixture',database_type:'PRIMARY',is_using_scram_auth:true,db_user:`postgres.${ref}`,db_host:poolerHost,db_port:6543,db_name:'postgres',connection_string:connection,connectionString:connection,default_pool_size:15,max_client_conn:200,pool_mode:'transaction'}];};
test('HTTP adapter uses fixed role endpoint with bounded timeout and redirect rejection',async()=>{
 assert.equal(typeof implementation.createB2HttpAdapter,'function');let seen;
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async(url,options)=>{seen={url,options};return new Response(JSON.stringify({role:'cli_login_postgres',password:'test-pass',ttl_seconds:300}),{status:201});}});
 assert.deepEqual(await adapter(request()),{role:'cli_login_postgres',password:'test-pass',ttl_seconds:300});
 assert.equal(seen.options.redirect,'error');assert.equal(seen.options.method,'POST');assert.ok(seen.options.signal instanceof AbortSignal);
 assert.equal(seen.options.body,'{"read_only":false}');
});
test('HTTP adapter reads only the fixed primary pooler endpoint with no body',async()=>{
 let seen;const adapter=implementation.createB2HttpAdapter({fetchImpl:async(url,options)=>{seen={url,options};return new Response(JSON.stringify(poolerConfig()),{status:200});}});
 assert.deepEqual(await adapter(poolerRequest()),poolerConfig());
 assert.equal(seen.url,`https://api.supabase.com/v1/projects/${ref}/config/database/pooler`);
 assert.equal(seen.options.method,'GET');assert.equal(seen.options.redirect,'error');
 assert.equal(seen.options.body,undefined);assert.deepEqual(seen.options.headers,{Authorization:'Bearer test-token'});
});
test('HTTP adapter reads the exact network-ban inventory without exposing provider objects',async()=>{
 let seen;const adapter=implementation.createB2HttpAdapter({fetchImpl:async(url,options)=>{seen={url,options};return new Response(JSON.stringify({banned_ipv4_addresses:['198.51.100.17']}),{status:201});}});
 assert.deepEqual(await adapter(banListRequest()),{bannedIpv4Addresses:['198.51.100.17']});
 assert.equal(seen.url,`https://api.supabase.com/v1/projects/${ref}/network-bans/retrieve`);
 assert.equal(seen.options.method,'POST');assert.equal(seen.options.body,undefined);
 assert.deepEqual(seen.options.headers,{Authorization:'Bearer test-token'});
});
for(const [name,body] of [
 ['literal duplicate key',
  '{"banned_ipv4_addresses":["198.51.100.17","203.0.113.10"],"banned_ipv4_addresses":["198.51.100.17"]}'],
 ['escaped-equivalent duplicate key',
  '{"banned_ipv4_addresses":["198.51.100.17"],"banned_ipv4_address\\u0065s":[]}'],
])test(`HTTP network-ban inventory rejects ${name} before object normalization`,async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response(body,{status:201})});
 await assert.rejects(()=>adapter(banListRequest()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
});
for(const status of [401,403,429,500])test(`HTTP network-ban inventory preserves only safe status ${status}`,async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response('SYNTHETIC_SECRET_MARKER',{status})});
 let captured;await assert.rejects(()=>adapter(banListRequest()),error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'HTTP_REJECTED',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0,httpStatus:status,
 });
 assert.doesNotMatch(JSON.stringify(implementation.readB2ExplicitConnectionDiagnostic(captured)),/SYNTHETIC_SECRET_MARKER/);
});
test('HTTP network-ban inventory classifies transport without exposing provider text',async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{throw new Error('SYNTHETIC_SECRET_MARKER');}});
 let captured;await assert.rejects(()=>adapter(banListRequest()),error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'TRANSPORT',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0,
 });
 assert.doesNotMatch(String(captured.stack),/SYNTHETIC_SECRET_MARKER/);
});
test('HTTP adapter can remove only the requester network ban',async()=>{
 let seen;const adapter=implementation.createB2HttpAdapter({fetchImpl:async(url,options)=>{seen={url,options};return new Response(null,{status:200});}});
 assert.deepEqual(await adapter(unbanRequest()),{networkBanRemoved:true});
 assert.equal(seen.url,`https://api.supabase.com/v1/projects/${ref}/network-bans`);
 assert.equal(seen.options.method,'DELETE');assert.equal(seen.options.redirect,'error');
 assert.deepEqual(seen.options.headers,{Authorization:'Bearer test-token','Content-Type':'application/json'});
 assert.equal(seen.options.body,'{"ipv4_addresses":[],"requester_ip":true}');
});
for(const [name,change] of [
 ['nonempty address list',s=>s.body.ipv4_addresses=['198.51.100.17']],
 ['multiple addresses',s=>s.body.ipv4_addresses.push('198.51.100.17','203.0.113.10')],
 ['invalid address',s=>s.body.ipv4_addresses=['not-an-ip']],
 ['CIDR address',s=>s.body.ipv4_addresses=['198.51.100.0/24']],
 ['IPv6 address',s=>s.body.ipv4_addresses=['2001:db8::1']],
 ['requester disabled',s=>s.body.requester_ip=false],
 ['extra property',s=>s.body.identifier='broad'],
 ['wrong method',s=>s.method='POST'],
 ['wrong endpoint',s=>s.url+='?all=true'],
]) test(`HTTP explicit unban rejects ${name} before fetch`,async()=>{
 let calls=0;const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{calls++;return new Response(null,{status:200});}});
 const spec=unbanRequest();change(spec);await assert.rejects(()=>adapter(spec),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,0);
});
test('HTTP explicit unban rejects provider failure without exposing its body',async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response('SYNTHETIC_SECRET_MARKER',{status:403})});
 let captured;await assert.rejects(()=>adapter(unbanRequest()),error=>{captured=error;return true;});
 assert.equal(captured.message,'B2_EXPLICIT_CONNECTION_FAILED');
 assert.equal(captured.stack,'Error: B2_EXPLICIT_CONNECTION_FAILED');
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'HTTP_REJECTED',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0,httpStatus:403,
 });
 assert.doesNotMatch(JSON.stringify(implementation.readB2ExplicitConnectionDiagnostic(captured)),/SYNTHETIC_SECRET_MARKER/);
});
for(const status of [401,403,429,500])test(`HTTP explicit unban preserves only safe status ${status}`,async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response('SYNTHETIC_SECRET_MARKER',{status})});
 let captured;await assert.rejects(()=>adapter(unbanRequest()),error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'HTTP_REJECTED',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0,httpStatus:status,
 });
});
test('HTTP explicit unban classifies transport without exposing provider text',async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{throw new Error('SYNTHETIC_SECRET_MARKER');}});
 let captured;await assert.rejects(()=>adapter(unbanRequest()),error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'TRANSPORT',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0,
 });
 assert.doesNotMatch(String(captured.stack),/SYNTHETIC_SECRET_MARKER/);
});
for(const [name,body] of [
 ['duplicate addresses',{banned_ipv4_addresses:['198.51.100.17','198.51.100.17']}],
 ['invalid address',{banned_ipv4_addresses:['not-an-ip']}],
 ['CIDR address',{banned_ipv4_addresses:['198.51.100.0/24']}],
 ['IPv6 address',{banned_ipv4_addresses:['2001:db8::1']}],
 ['unexpected wrapper',{backups:[]}],
 ['extra property',{banned_ipv4_addresses:[],extra:true}],
 ['excessive inventory',{banned_ipv4_addresses:Array.from({length:65},(_,index)=>`198.51.100.${index+1}`)}],
])test(`HTTP network-ban inventory rejects ${name}`,async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response(JSON.stringify(body),{status:201})});
 await assert.rejects(()=>adapter(banListRequest()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
});
test('orchestration classifies a structurally invalid provider response as output, not transport',async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response('not-json',{status:200})});
 let captured;await assert.rejects(()=>implementation.runB2ExplicitConnection({phase:'dry-run',projectRef:ref,
  host:`db.${ref}.supabase.co`,token:'test-token',cwd:'C:/fixture',manifest:{resources:{migrations:[]}},
  verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),request:adapter,
  execute:async()=>{assert.fail('invalid provider output must stop before subprocess');},wait:async()=>{},
  clock:()=>0,monotonicClock:(()=>{let value=0;return()=>{const result=value;value+=25;return result;};})()}),
 error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
  boundary:'POOLER_CONFIG',kind:'OUTPUT_INVALID',attempt:0,elapsedMs:25,exitCode:null,stdoutBytes:0,stderrBytes:0});
});
for(const [name,change] of [ ['wrong destination',s=>s.url='https://evil.invalid'],['redirect',s=>s.redirect='follow'],['wrong method',s=>s.method='DELETE'],['different body',s=>s.body={read_only:true}],['unbounded timeout',s=>s.timeoutMs=0]]) {
 test(`HTTP rejects ${name} before fetch`,async()=>{let calls=0;assert.equal(typeof implementation.createB2HttpAdapter,'function');const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{calls++;}});const spec=request();change(spec);await assert.rejects(()=>adapter(spec));assert.equal(calls,0);});
}
for(const [name,response] of [['unauthorized',()=>new Response('test-token',{status:401})],['oversized',()=>new Response('x'.repeat(65537),{status:201})],['invalid JSON',()=>new Response('bad',{status:201})],['invalid role',()=>new Response(JSON.stringify({role:'postgres',password:'test-pass'}),{status:201})]]) {
 test(`HTTP ${name} returns only constant error and no retry`,async()=>{assert.equal(typeof implementation.createB2HttpAdapter,'function');let calls=0;const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{calls++;return response();}});await assert.rejects(()=>adapter(request()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,1);});
}
for(const ttl_seconds of [undefined,0,-1,300.5,'300']) {
 test('HTTP rejects invalid login-role ttl before returning credentials',async()=>{
  const body={role:'cli_login_postgres',password:'test-pass'};if(ttl_seconds!==undefined)body.ttl_seconds=ttl_seconds;
  const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response(JSON.stringify(body),{status:201})});
  await assert.rejects(()=>adapter(request()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 });
}
for(const [name,response] of [['wrong status',()=>new Response(JSON.stringify(poolerConfig()),{status:201})],['oversized',()=>new Response('x'.repeat(65537),{status:200})],['invalid JSON',()=>new Response('bad',{status:200})],['ambiguous primary',()=>new Response(JSON.stringify([...poolerConfig(),...poolerConfig()]),{status:200})]]) {
 test(`pooler HTTP ${name} returns only constant error and no retry`,async()=>{let calls=0;const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>{calls++;return response();}});await assert.rejects(()=>adapter(poolerRequest()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,1);});
}
function workspaceFixture(){
 const root=mkdtempSync(join(fileURLToPath(new URL('../',import.meta.url)),'.b2-adapter-test-'));
 const hash=x=>createHash('sha256').update(x).digest('hex');const binary=Buffer.from('not executable fixture');const binaryPath=join(root,'fake');writeFileSync(binaryPath,binary);
 const bytes=Buffer.from('[functions.example]\nverify_jwt = true\n');
 return {root,workspace:createHermeticMigrationWorkspace({parent:root,binaryPath,binarySha256:hash(binary),files:[{path:'supabase/config.toml',bytes,sha256:hash(bytes)}]})};
}
const execution=w=>({executable:w.binaryPath,cwd:w.cwd,args:['db','push','--db-url',`postgresql://cli_login_postgres.${ref}@${poolerHost}:5432/postgres?sslmode=verify-full`,'--skip-vault','--yes','--dry-run','--output-format','json'],env:{PGPASSWORD:'test-pass'},shell:false,timeoutMs:120000,notBeforeMs:0,deadlineMs:Number.MAX_SAFE_INTEGER,maxBuffer:1048576});
const readiness=w=>({executable:w.binaryPath,cwd:w.cwd,args:['db','query','--db-url',`postgresql://cli_login_postgres.${ref}@${poolerHost}:5432/postgres?sslmode=verify-full`,'--agent=no','--output=json',"select session_user = 'cli_login_postgres' and current_user = 'postgres' and current_database() = 'postgres' as ok"],env:{PGPASSWORD:'test-pass'},shell:false,timeoutMs:15000,notBeforeMs:0,deadlineMs:Number.MAX_SAFE_INTEGER,maxBuffer:65536});
test('executor uses pinned absolute binary, no shell and isolated environment',async()=>{
 assert.equal(typeof implementation.createB2Executor,'function');const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(file,args,options,callback)=>{seen={file,args,options};callback(null,'{}','ignored');}});
 assert.deepEqual(await execute(execution(workspace)),{exitCode:0,stdout:'{}'});
 assert.equal(seen.file,workspace.binaryPath);assert.deepEqual(seen.options.env,{PGPASSWORD:'test-pass',PGSSLROOTCERT:workspace.rootCertificatePath,HOME:workspace.homePath,USERPROFILE:workspace.homePath,XDG_CONFIG_HOME:workspace.homePath,DO_NOT_TRACK:'1',SUPABASE_NO_UPDATE_NOTIFIER:'1',SUPABASE_TELEMETRY_DISABLED:'1'});assert.equal(seen.options.shell,false);assert.equal(seen.options.windowsHide,true);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor rejects caller-controlled root certificate before spawn',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(file,args,options,callback)=>{calls++;callback(null,'{}','');}});
 const specification=execution(workspace);specification.env.PGSSLROOTCERT='C:/untrusted/root-ca.crt';
 await assert.rejects(()=>execute(specification),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor permits only the exact bounded read-only readiness query',async()=>{
 const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(file,args,options,callback)=>{seen={file,args,options};callback(null,'[{"ok":true}]\n','ignored');}});
 assert.deepEqual(await execute(readiness(workspace)),{exitCode:0,stdout:'[{"ok":true}]\n'});
 assert.equal(seen.options.timeout,15000);assert.equal(seen.options.maxBuffer,65536);
 assert.equal(seen.args.at(-1),"select session_user = 'cli_login_postgres' and current_user = 'postgres' and current_database() = 'postgres' as ok");
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor permits a reduced readiness timeout that preserves the migration push reserve',async()=>{
 const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(file,args,options,callback)=>{seen={file,args,options};callback(null,'[{"ok":true}]\n','');}});
 const specification=readiness(workspace);specification.timeoutMs=12000;
 assert.deepEqual(await execute(specification),{exitCode:0,stdout:'[{"ok":true}]\n'});
 assert.equal(seen.options.timeout,12000);assert.equal(seen.options.maxBuffer,65536);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor recalculates readiness timeout after the final workspace preflight',async()=>{
 const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,clock:()=>1000,execFileImpl:(file,args,options,callback)=>{seen=options;callback(null,'[{"ok":true}]\n','');}});
 const specification=readiness(workspace);specification.deadlineMs=13000;
 assert.deepEqual(await execute(specification),{exitCode:0,stdout:'[{"ok":true}]\n'});
 assert.equal(seen.timeout,12000);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor permits the exact ten-second readiness floor after preflight',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;
 const execute=implementation.createB2Executor({workspace,clock:()=>3000,execFileImpl:(file,args,options,callback)=>{calls++;assert.equal(options.timeout,10000);callback(null,'[{"ok":true}]\n','');}});
 const specification=readiness(workspace);specification.deadlineMs=13000;
 await execute(specification);assert.equal(calls,1);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor rejects a readiness spawn with only 9999 milliseconds after preflight',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;let captured;
 const execute=implementation.createB2Executor({workspace,clock:()=>3001,execFileImpl:(file,args,options,callback)=>{calls++;callback(null,'[{"ok":true}]\n','');}});
 const specification=readiness(workspace);specification.deadlineMs=13000;
 await assert.rejects(()=>execute(specification),error=>{captured=error;return true;});
 assert.equal(calls,0);assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXPIRY_BUDGET',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor rejects a push whose final preflight consumed the protected mutation budget',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;let captured;
 const execute=implementation.createB2Executor({workspace,clock:()=>3001,execFileImpl:(file,args,options,callback)=>{calls++;callback(null,'{}','');}});
 const specification=execution(workspace);specification.deadlineMs=123000;
 await assert.rejects(()=>execute(specification),error=>{captured=error;return true;});
 assert.equal(calls,0);assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'DRY_RUN',kind:'EXPIRY_BUDGET',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor rejects a final clock sample that regresses behind the orchestrator preflight',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;let captured;
 const execute=implementation.createB2Executor({workspace,clock:()=>3000,execFileImpl:(file,args,options,callback)=>{calls++;callback(null,'[{"ok":true}]\n','');}});
 const specification=readiness(workspace);specification.notBeforeMs=3001;specification.deadlineMs=13000;
 await assert.rejects(()=>execute(specification),error=>{captured=error;return true;});
 assert.equal(calls,0);assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'CONTEXT_INVALID',attempt:0,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 }finally{rmSync(root,{recursive:true,force:true});}
});
for(const [name,change] of [
 ['mutating SQL',x=>x.args[x.args.length-1]='delete from private.publication_drafts'],
 ['old role predicate',x=>x.args[x.args.length-1]="select current_user = 'cli_login_postgres' and current_database() = 'postgres' as ok"],
 ['linked target',x=>x.args[2]='--linked'],
 ['agent mode',x=>x.args[4]='--agent=yes'],
 ['output mode',x=>x.args[5]='--output=table'],
 ['long timeout',x=>x.timeoutMs=120000],
 ['large buffer',x=>x.maxBuffer=1048576],
]) test(`executor rejects readiness ${name} before spawn`,async()=>{const {root,workspace}=workspaceFixture();try{let calls=0;const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{calls++;cb(null,'[]','');}});const spec=readiness(workspace);change(spec);await assert.rejects(()=>execute(spec),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,0);}finally{rmSync(root,{recursive:true,force:true});}});
for(const [name,change] of [['extra argument',x=>x.args.push('--include-all')],['inherited token',x=>x.env.SUPABASE_ACCESS_TOKEN='token'],['alternate executable',x=>x.executable='supabase'],['alternate cwd',x=>x.cwd='elsewhere'],['shell enabled',x=>x.shell=true]]) {
 test(`executor rejects ${name} without spawn`,async()=>{assert.equal(typeof implementation.createB2Executor,'function');const {root,workspace}=workspaceFixture();try{let calls=0;const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{calls++;cb(null,'{}','');}});const spec=execution(workspace);change(spec);await assert.rejects(()=>execute(spec));assert.equal(calls,0);}finally{rmSync(root,{recursive:true,force:true});}});
}
for(const [name,dsn] of [
 ['old direct host',`postgresql://cli_login_postgres@db.${ref}.supabase.co:5432/postgres?sslmode=verify-full`],
 ['missing tenant suffix',`postgresql://cli_login_postgres@${poolerHost}:5432/postgres?sslmode=verify-full`],
 ['wrong tenant suffix',`postgresql://cli_login_postgres.wrong@${poolerHost}:5432/postgres?sslmode=verify-full`],
 ['lookalike host',`postgresql://cli_login_postgres.${ref}@${poolerHost}.evil.invalid:5432/postgres?sslmode=verify-full`],
 ['transaction port',`postgresql://cli_login_postgres.${ref}@${poolerHost}:6543/postgres?sslmode=verify-full`],
]) test(`executor rejects ${name} DSN before spawn`,async()=>{const {root,workspace}=workspaceFixture();try{let calls=0;const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{calls++;cb(null,'{}','');}});const spec=execution(workspace);spec.args[3]=dsn;await assert.rejects(()=>execute(spec),{message:'B2_EXPLICIT_CONNECTION_FAILED'});assert.equal(calls,0);}finally{rmSync(root,{recursive:true,force:true});}});
test('executor suppresses secret-bearing spawn errors',async()=>{assert.equal(typeof implementation.createB2Executor,'function');const {root,workspace}=workspaceFixture();try{const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>cb(Error('test-pass'))});await assert.rejects(()=>execute(execution(workspace)),{message:'B2_EXPLICIT_CONNECTION_FAILED'});}finally{rmSync(root,{recursive:true,force:true});}});
for(const [name,specification,error,kind,exitCode] of [
 ['readiness timeout',readiness,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:true,code:null}),'TIMEOUT',null],
 ['dry-run nonzero',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:28}),'EXIT_NONZERO',28],
 ['dry-run spawn',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:'ENOENT'}),'SPAWN',null],
 ['dry-run max-buffer',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}),'OUTPUT_INVALID',null],
 ['dry-run highest signed exit',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:0x7fffffff}),'EXIT_NONZERO',0x7fffffff],
 ['dry-run first unsigned exit',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:0x80000000}),'EXIT_NONZERO',0x80000000],
 ['dry-run highest unsigned exit',execution,Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:0xffffffff}),'EXIT_NONZERO',0xffffffff],
]) test(`executor mints a closed ${name} diagnostic without copying child output`,async()=>{
 const {root,workspace}=workspaceFixture();try{let monotonic=0;
  const execute=implementation.createB2Executor({workspace,monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},
   execFileImpl:(f,a,o,cb)=>cb(error,'out','SYNTHETIC_SECRET_MARKER')});
  let captured;await assert.rejects(()=>execute(specification(workspace)),value=>{captured=value;return true;});
  const diagnostic=implementation.readB2ExplicitConnectionDiagnostic(captured);
  assert.deepEqual(diagnostic,{phase:'B2_EXPLICIT_CONNECTION',
   boundary:specification===readiness?'READINESS':'DRY_RUN',kind,attempt:0,elapsedMs:25,exitCode,
   stdoutBytes:3,stderrBytes:Buffer.byteLength('SYNTHETIC_SECRET_MARKER')});
  assert.equal(Object.hasOwn(captured,'diagnostic'),false);assert.equal(captured.stack,'Error: B2_EXPLICIT_CONNECTION_FAILED');
  assert.doesNotMatch(JSON.stringify(diagnostic)+captured.stack,/SYNTHETIC_SECRET_MARKER/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor classifies a synchronous child-process launch failure without exposing it',async()=>{
 const {root,workspace}=workspaceFixture();try{let monotonic=0;const execute=implementation.createB2Executor({workspace,
  monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},
  execFileImpl:()=>{throw new Error('SYNTHETIC_SECRET_MARKER');}});
 let captured;await assert.rejects(()=>execute(execution(workspace)),error=>{captured=error;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
  boundary:'DRY_RUN',kind:'SPAWN',attempt:0,elapsedMs:25,exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.doesNotMatch(String(captured.stack),/SYNTHETIC_SECRET_MARKER/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('executor does not invoke hostile child-error accessors while classifying failure',async()=>{
 const {root,workspace}=workspaceFixture();try{let inspected=0;let monotonic=0;
  const hostile=Object.defineProperties(new Error('SYNTHETIC_SECRET_MARKER'),{
   killed:{get(){inspected++;throw new Error('SYNTHETIC_SECRET_MARKER');}},
   code:{get(){inspected++;throw new Error('SYNTHETIC_SECRET_MARKER');}},
  });
  const execute=implementation.createB2Executor({workspace,
   monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},
   execFileImpl:(f,a,o,cb)=>cb(hostile,'','SYNTHETIC_SECRET_MARKER')});
  let captured;await assert.rejects(()=>execute(execution(workspace)),error=>{captured=error;return true;});
  assert.equal(inspected,0);
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
   boundary:'DRY_RUN',kind:'SPAWN',attempt:0,elapsedMs:25,exitCode:null,stdoutBytes:0,
   stderrBytes:Buffer.byteLength('SYNTHETIC_SECRET_MARKER')});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('orchestration rejects accessor-backed subprocess results without invoking accessors',async()=>{
 let inspected=0;const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;
 const hostile=Object.defineProperties({}, {
  exitCode:{get(){inspected++;throw new Error('SYNTHETIC_SECRET_MARKER');}},
  stdout:{value:'SYNTHETIC_SECRET_MARKER'},stderr:{value:'SYNTHETIC_SECRET_MARKER'},
 });
 let monotonic=0;let captured;await assert.rejects(()=>implementation.runB2ExplicitConnection({phase:'dry-run',
  projectRef:ref,host:`db.${ref}.supabase.co`,token:'test-token',cwd:'C:/fixture',
  manifest:{resources:{migrations:[]}},clock:()=>0,
  monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},wait:async()=>{},
  verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
  request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,
   db_host:poolerHost,db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,
   connectionString:connection}]:{role:'cli_login_postgres',password:'test-pass',ttl_seconds:300},
  execute:async()=>hostile}),error=>{captured=error;return true;});
 assert.equal(inspected,0);
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
  boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:1,elapsedMs:25,exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.doesNotMatch(String(captured.stack),/SYNTHETIC_SECRET_MARKER/);
});
test('HTTP rejects undocumented success status 200',async()=>{
 const adapter=implementation.createB2HttpAdapter({fetchImpl:async()=>new Response(JSON.stringify({role:'cli_login_postgres',password:'test-pass'}),{status:200})});
 await assert.rejects(()=>adapter(request()),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
});
test('executor isolates HOME USERPROFILE and XDG to metadata-only managed workspace home',async()=>{
 const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,options,cb)=>{seen=options.env;cb(null,'{}','');}});
 await execute(execution(workspace));assert.equal(seen.HOME,join(workspace.cwd,'home'));assert.equal(seen.USERPROFILE,seen.HOME);assert.equal(seen.XDG_CONFIG_HOME,seen.HOME);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('unexpected managed-home contents stop executable before spawn',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{calls++;cb(null,'{}','');}});
 writeFileSync(join(workspace.cwd,'home','unexpected'),'not allowed');await assert.rejects(()=>execute(execution(workspace)));assert.equal(calls,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('missing managed home fails before executable launch',async()=>{
 const {root,workspace}=workspaceFixture();try{let calls=0;const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{calls++;cb(null,'{}','');}});
 rmSync(workspace.homePath,{recursive:true,force:true});await assert.rejects(()=>execute(execution(workspace)));assert.equal(calls,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('unexpected home write during executable run fails closed',async()=>{
 const {root,workspace}=workspaceFixture();try{let monotonic=0;const execute=implementation.createB2Executor({workspace,
  monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},
  execFileImpl:(f,a,o,cb)=>{writeFileSync(join(workspace.homePath,'unexpected'),'bad');cb(null,'{}','');}});
 let captured;await assert.rejects(()=>execute(execution(workspace)),value=>{captured=value;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
  boundary:'HERMETIC_POSTCHECK',kind:'WORKSPACE_DRIFT',attempt:0,elapsedMs:25,exitCode:null,stdoutBytes:2,stderrBytes:0});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('pinned root certificate mutation during executable run fails closed',async()=>{
 const {root,workspace}=workspaceFixture();try{let monotonic=0;const execute=implementation.createB2Executor({workspace,
  monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},
  execFileImpl:(f,a,o,cb)=>{rmSync(workspace.rootCertificatePath,{force:true});writeFileSync(workspace.rootCertificatePath,'changed');cb(null,'{}','');}});
 let captured;await assert.rejects(()=>execute(execution(workspace)),value=>{captured=value;return true;});
 assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
  boundary:'HERMETIC_POSTCHECK',kind:'WORKSPACE_DRIFT',attempt:0,elapsedMs:25,exitCode:null,stdoutBytes:2,stderrBytes:0});
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('connection orchestration aborts on the first persistent hermetic postcheck drift',async()=>{
 const {root,workspace}=workspaceFixture();try{
  const unexpected=join(workspace.homePath,'unexpected');
  let spawns=0;
   const adapter=implementation.createB2Executor({workspace,clock:()=>0,
    monotonicClock:(()=>{let value=0;return()=>{const result=value;value+=25;return result;};})(),
   execFileImpl:(f,a,o,cb)=>{spawns++;writeFileSync(unexpected,'bad');cb(null,'[{"ok":true}]','');}});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;let monotonic=0;let captured;
  await assert.rejects(()=>implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,host:`db.${ref}.supabase.co`,
   token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>0,
   monotonicClock:()=>{const value=monotonic;monotonic+=25;return value;},wait:async()=>{},
   verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
   request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
    db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}]
    :{role:'cli_login_postgres',password:'test-pass',ttl_seconds:300},
   execute:adapter}),error=>{captured=error;return true;});
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
   boundary:'HERMETIC_POSTCHECK',kind:'WORKSPACE_DRIFT',attempt:1,elapsedMs:25,exitCode:null,
   stdoutBytes:13,stderrBytes:0});
  assert.equal(spawns,1);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('a hermetic postcheck drift after reconciliation preserves its trusted diagnostic',async()=>{
 const {root,workspace}=workspaceFixture();try{
  const unexpected=join(workspace.homePath,'unexpected');let spawns=0;let unbans=0;let inventoryReads=0;
  const adapter=implementation.createB2Executor({workspace,clock:()=>0,monotonicClock:()=>0,
   execFileImpl:(file,args,options,callback)=>{
    spawns++;
    if(spawns<4){callback(Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:28}),'','connection refused');return;}
    writeFileSync(unexpected,'bad');callback(null,'[{"ok":true}]','');
   }});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;let captured;
  await assert.rejects(()=>implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>0,
   monotonicClock:()=>0,wait:async()=>{},verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
   request:async spec=>{
    if(spec.method==='GET')return [{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
     db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}];
    if(spec.url.endsWith('/cli/login-role'))return {role:'cli_login_postgres',password:'test-pass',ttl_seconds:300};
    if(spec.url.endsWith('/network-bans/retrieve')){
     inventoryReads++;return {bannedIpv4Addresses:inventoryReads===1?['198.51.100.17']:[]};
    }
    if(spec.method==='DELETE'){unbans++;return {networkBanRemoved:true};}
    assert.fail('unexpected request');
   },execute:adapter}),error=>{captured=error;return true;});
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
   boundary:'HERMETIC_POSTCHECK',kind:'WORKSPACE_DRIFT',attempt:4,elapsedMs:0,exitCode:null,
   stdoutBytes:13,stderrBytes:0});
   assert.equal(spawns,4);assert.equal(unbans,1);assert.equal(inventoryReads,2);
  assert.equal(captured.stack,'Error: B2_EXPLICIT_CONNECTION_FAILED');
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('connection orchestration preserves the prior probe failure when concrete preflight exhausts the next budget',async()=>{
 const {root,workspace}=workspaceFixture();try{let spawns=0;let waits=0;let adapterClockIndex=0;
  const adapterClockValues=[0,15001];
  const adapter=implementation.createB2Executor({workspace,clock:()=>adapterClockValues[Math.min(adapterClockIndex++,1)],
   monotonicClock:()=>0,execFileImpl:(file,args,options,callback)=>{
    spawns++;callback(Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:false,code:28}),'x','yy');
   }});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;let captured;
  await assert.rejects(()=>implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>0,
   monotonicClock:()=>0,wait:async()=>{waits++;},verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
   request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
    db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}]
    :{role:'cli_login_postgres',password:'test-pass',ttl_seconds:150},execute:adapter}),error=>{captured=error;return true;});
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
    boundary:'READINESS',kind:'EXIT_NONZERO',attempt:1,elapsedMs:0,exitCode:28,stdoutBytes:1,stderrBytes:2,
    readinessFailureClass:'UNCLASSIFIED'});
  assert.equal(spawns,1);assert.equal(waits,1);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('150-second role retains a bounded retry through positive revalidation and executor handoff time',async()=>{
 const {root,workspace}=workspaceFixture();try{let now=0;let spawns=0;let waits=0;let contextChecks=0;
  const timeouts=[];
  const adapter=implementation.createB2Executor({workspace,clock:()=>{now+=1;return now;},monotonicClock:()=>0,
   execFileImpl:(file,args,options,callback)=>{
    spawns++;timeouts.push(options.timeout);
    if(args[1]==='query'){
     now+=options.timeout;
     if(spawns===1){callback(Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:true,code:null}),'','connection timed out');return;}
     callback(null,'[{"ok":true}]','');return;
    }
    callback(null,JSON.stringify({dryRun:true,message:'ok',migrations:[],roles:[],seeds:[],upToDate:true}),'');
   }});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;
  const result=await implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>now,
   monotonicClock:()=>0,wait:async delay=>{waits++;now+=delay;},
   verifyContext:async()=>{contextChecks++;if(contextChecks>1)now+=1;
    return {cliVersion:'2.120.0',effectiveConfigVerified:true};},
   request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
    db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}]
    :{role:'cli_login_postgres',password:'test-pass',ttl_seconds:150},execute:adapter});
  assert.deepEqual(result,{complete:true,pending_versions:[]});
  assert.equal(spawns,3);assert.equal(waits,1);assert.equal(contextChecks,4);
  assert.ok(timeouts[0]>=10000&&timeouts[1]>=10000);assert.equal(timeouts[2],120000);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('150-second role retains its retry after realistic role mint and concrete handoff latency',async()=>{
 const {root,workspace}=workspaceFixture();try{let now=0;let spawns=0;let waits=0;let contextChecks=0;
  const timeouts=[];
  const adapter=implementation.createB2Executor({workspace,clock:()=>{now+=1;return now;},monotonicClock:()=>0,
   execFileImpl:(file,args,options,callback)=>{
    spawns++;timeouts.push(options.timeout);
    if(args[1]==='query'){
     now+=options.timeout;
     if(spawns===1){callback(Object.assign(new Error('SYNTHETIC_SECRET_MARKER'),{killed:true,code:null}),'','connection timed out');return;}
     callback(null,'[{"ok":true}]','');return;
    }
    callback(null,JSON.stringify({dryRun:true,message:'ok',migrations:[],roles:[],seeds:[],upToDate:true}),'');
   }});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;
  const result=await implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>now,
   monotonicClock:()=>0,wait:async delay=>{waits++;now+=delay;},
   verifyContext:async()=>{contextChecks++;if(contextChecks>1)now+=1;
    return {cliVersion:'2.120.0',effectiveConfigVerified:true};},
   request:async spec=>{
    if(spec.method==='GET')return [{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
     db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}];
    now+=251;return {role:'cli_login_postgres',password:'test-pass',ttl_seconds:150};
   },execute:adapter});
  assert.deepEqual(result,{complete:true,pending_versions:[]});
  assert.equal(spawns,3);assert.equal(waits,1);assert.equal(contextChecks,4);
  assert.ok(timeouts[0]>=10000&&timeouts[1]>=10000);assert.equal(timeouts[2],120000);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('connection orchestration treats a regressing concrete clock as terminal context failure',async()=>{
 const {root,workspace}=workspaceFixture();try{let spawns=0;let waits=0;let captured;
  const adapter=implementation.createB2Executor({workspace,clock:()=>999,monotonicClock:()=>0,
   execFileImpl:(file,args,options,callback)=>{spawns++;callback(null,'[{"ok":true}]','');}});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;
  await assert.rejects(()=>implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},clock:()=>1000,
   monotonicClock:()=>0,wait:async()=>{waits++;},verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
   request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
    db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}]
    :{role:'cli_login_postgres',password:'test-pass',ttl_seconds:150},execute:adapter}),error=>{captured=error;return true;});
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
   boundary:'READINESS',kind:'CONTEXT_INVALID',attempt:1,elapsedMs:0,exitCode:null,stdoutBytes:0,stderrBytes:0});
  assert.equal(spawns,0);assert.equal(waits,0);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('connection orchestration rejects an outer clock rollback even when the concrete clock recovers to its high-water',async()=>{
 const {root,workspace}=workspaceFixture();try{let spawns=0;let captured;let outerIndex=0;let innerIndex=0;
  const outerValues=[0,0,1000];const innerValues=[14000,14000];
  const adapter=implementation.createB2Executor({workspace,
   clock:()=>innerValues[Math.min(innerIndex++,innerValues.length-1)],monotonicClock:()=>0,
   execFileImpl:(file,args,options,callback)=>{spawns++;callback(null,args[1]==='query'?'[{"ok":true}]':'{}','');}});
  const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres`;
  await assert.rejects(()=>implementation.runB2HermeticConnection({workspace,phase:'dry-run',projectRef:ref,
   host:`db.${ref}.supabase.co`,token:'test-token',manifest:{resources:{migrations:[]}},
   clock:()=>outerValues[Math.min(outerIndex++,outerValues.length-1)],monotonicClock:()=>0,wait:async()=>{},
   verifyContext:async()=>({cliVersion:'2.120.0',effectiveConfigVerified:true}),
   request:async spec=>spec.method==='GET'?[{database_type:'PRIMARY',db_user:`postgres.${ref}`,db_host:poolerHost,
    db_port:6543,db_name:'postgres',pool_mode:'transaction',connection_string:connection,connectionString:connection}]
    :{role:'cli_login_postgres',password:'test-pass',ttl_seconds:300},execute:adapter}),error=>{captured=error;return true;});
  assert.deepEqual(implementation.readB2ExplicitConnectionDiagnostic(captured),{phase:'B2_EXPLICIT_CONNECTION',
   boundary:'DRY_RUN',kind:'CONTEXT_INVALID',attempt:0,elapsedMs:0,exitCode:null,stdoutBytes:0,stderrBytes:0});
  assert.equal(spawns,1);
 }finally{rmSync(root,{recursive:true,force:true});}
});


test('executor explicitly disables CLI telemetry and update checks without inheriting environment',async()=>{
 const {root,workspace}=workspaceFixture();try{let seen;
 const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{seen=o.env;cb(null,'{}','');}});
 await execute(execution(workspace));
 assert.equal(seen.DO_NOT_TRACK,'1');assert.equal(seen.SUPABASE_NO_UPDATE_NOTIFIER,'1');assert.equal(seen.SUPABASE_TELEMETRY_DISABLED,'1');
 assert.equal(seen.SUPABASE_ACCESS_TOKEN,undefined);
 assert.deepEqual(Object.keys(seen).sort(),['DO_NOT_TRACK','HOME','PGPASSWORD','PGSSLROOTCERT','SUPABASE_NO_UPDATE_NOTIFIER','SUPABASE_TELEMETRY_DISABLED','USERPROFILE','XDG_CONFIG_HOME'].sort());
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('malicious CLI metadata output is rejected without exposing file contents',async()=>{
 const {root,workspace}=workspaceFixture();try{const execute=implementation.createB2Executor({workspace,execFileImpl:(f,a,o,cb)=>{writeFileSync(join(workspace.homePath,'.supabase','telemetry.json'),'{"distinct_id":"SYNTHETIC_SECRET_MARKER"}');cb(null,'{}','');}});
 await assert.rejects(()=>execute(execution(workspace)),error=>{assert.equal(error.message,'B2_EXPLICIT_CONNECTION_FAILED');assert.doesNotMatch(String(error.stack),/SYNTHETIC_SECRET_MARKER/);return true;});
 }finally{rmSync(root,{recursive:true,force:true});}
});
