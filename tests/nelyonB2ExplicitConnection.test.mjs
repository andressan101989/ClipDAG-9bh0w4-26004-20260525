import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { resolve } from 'node:path';
import * as explicitConnection from '../scripts/nelyon-b2-explicit-connection.mjs';
import { B2_AI_HANDOFF_V42_ADOPTION, B2_AI_HANDOFF_V42_ADOPTION_SHA256 } from '../scripts/nelyon-b2-function-deployment-proof.mjs';
const {runB2ExplicitConnection} = explicitConnection;
const ref='aewwdlvbwpczqyvkwvvj';
const secret='temporary-test-password';
const token='test-management-token';
const sessionPoolerHost='aws-0-us-east-1.pooler.supabase.com';
const primaryPoolerConfig=(overrides={})=>{
 const connection=`postgresql://postgres.${ref}:[YOUR-PASSWORD]@${sessionPoolerHost}:6543/postgres`;
 return [{
  identifier:'primary-fixture',database_type:'PRIMARY',is_using_scram_auth:true,
  db_user:`postgres.${ref}`,db_host:sessionPoolerHost,db_port:6543,db_name:'postgres',
  connection_string:connection,connectionString:connection,default_pool_size:15,
  max_client_conn:200,pool_mode:'transaction',...overrides,
 }];
};
const fixture=()=>{
 const calls=[];
 return {calls, input:{phase:'dry-run',projectRef:ref,host:`db.${ref}.supabase.co`,token,cwd:'fixture-workdir',
   manifest:{resources:{migrations:[{path:'supabase/migrations/20260102000000_b2.sql',version:'20260102000000'}]}},
   verifyContext:async()=>{calls.push('gate');return {cliVersion:'2.120.0',effectiveConfigVerified:true};},
   request:async spec=>{calls.push(spec);if(spec.method==='GET')return primaryPoolerConfig();
    if(spec.method==='POST')return {role:'cli_login_postgres',password:secret,ttl_seconds:300};
    if(spec.method==='DELETE')return {requesterUnbanned:true};throw new Error('unexpected request');},
   execute:async spec=>{calls.push(spec);return {exitCode:0,stdout:spec.args[1]==='query'
    ?JSON.stringify([{ok:true}]):JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};},
   wait:async()=>{},
 }};
};
test('explicit dry-run validates gate before mint, no credentials in argv or output',async()=>{
 const {input,calls}=fixture(); const result=await runB2ExplicitConnection(input);
 assert.deepEqual(result,{complete:true,pending_versions:['20260102000000']});
 assert.equal(calls[0],'gate'); assert.equal(calls.length,7);
 assert.equal(calls[1].url,`https://api.supabase.com/v1/projects/${ref}/config/database/pooler`);
 assert.equal(calls[1].method,'GET');
 assert.equal(calls[2].url,`https://api.supabase.com/v1/projects/${ref}/cli/login-role`);
 assert.deepEqual(calls[2].body,{read_only:false});
 assert.equal(calls[4].args[1],'query');assert.equal(calls[5],'gate');
 assert.equal(calls[4].args[6],"select session_user = 'cli_login_postgres' and current_user = 'postgres' and current_database() = 'postgres' as ok");
 assert.equal(calls[6].env.PGPASSWORD,secret);
 assert.deepEqual(Object.keys(calls[6].env),['PGPASSWORD']);
 assert.ok(calls[6].args.includes('--db-url'));
 assert.ok(!calls[6].args.includes('--project-ref'));
 assert.ok(calls[6].args.includes('--skip-vault'));
 assert.ok(calls[6].args.includes('--dry-run'));
 assert.ok(calls[6].args.some(x=>x.endsWith('?sslmode=verify-full')));
 assert.ok(!JSON.stringify(calls[6].args).includes(secret));
 assert.ok(!JSON.stringify(result).includes(secret));
});
test('protected transport checks authority at role mint and again immediately before applying', async () => {
 const cases = [
  { rejectAt: 'LOGIN_ROLE', expectedRequests: ['GET'], expectedCommands: [] },
  { rejectAt: 'APPLY', expectedRequests: ['GET', 'POST'], expectedCommands: ['query'] },
  { rejectAt: null, expectedRequests: ['GET', 'POST'], expectedCommands: ['query', 'push'] },
 ];
 for (const { rejectAt, expectedRequests, expectedCommands } of cases) {
  const { input, calls } = fixture();
  const gates = [];
  input.phase = 'apply';
  input.verifyMutation = async ({ boundary, minimumValidityMs }) => {
   assert.ok(minimumValidityMs >= 125000);
   gates.push(boundary);
   if (boundary === rejectAt) throw Error('synthetic revoked consent');
  };
  if (rejectAt) await assert.rejects(runB2ExplicitConnection(input), error => {
   const recorded = explicitConnection.readB2ExplicitConnectionDiagnostic(error);
   assert.equal(recorded?.boundary, rejectAt);
   assert.equal(recorded?.kind, 'CONTEXT_INVALID');
   assert.doesNotMatch(error.stack, /synthetic revoked consent/u);
   return true;
  });
  else assert.deepEqual(await runB2ExplicitConnection(input), { complete: true });
  assert.deepEqual(gates, rejectAt === 'LOGIN_ROLE' ? ['LOGIN_ROLE'] : ['LOGIN_ROLE', 'APPLY']);
  assert.deepEqual(calls.filter(call => call?.method).map(call => call.method), expectedRequests);
  assert.deepEqual(calls.filter(call => call?.args).map(call => call.args[1]), expectedCommands);
 }
});
test('a guarded dry-run cannot remove provider network bans', async () => {
 const { input, calls } = fixture();
 const execute = input.execute;
 let probes = 0;
 input.verifyMutation = async ({ boundary }) => calls.push(boundary);
 input.execute = spec => spec.args[1] === 'query' && ++probes <= 3
  ? { exitCode: 1, stdout: '', stderr: 'connection refused' } : execute(spec);
 assert.deepEqual(await runB2ExplicitConnection(input), { complete: true, pending_versions: ['20260102000000'] });
 assert.equal(probes, 4);
 assert.deepEqual(calls.filter(call => call?.method).map(call => call.method), ['GET', 'POST']);
 assert.deepEqual(calls.filter(call => call === 'LOGIN_ROLE' || call === 'DRY_RUN'), ['LOGIN_ROLE', 'DRY_RUN']);
});
test('uses the provider PRIMARY session pooler and never executes the IPv6-only direct host',async()=>{
 const {input,calls}=fixture();
 input.request=async specification=>{
  calls.push(specification);
  if(specification.method==='GET') return primaryPoolerConfig();
  if(specification.method==='POST') return {role:'cli_login_postgres',password:secret,ttl_seconds:300};
  throw new Error('unexpected provider request');
 };
 await runB2ExplicitConnection(input);
 assert.equal(calls[0],'gate');
 assert.equal(calls[1].method,'GET');
 assert.equal(calls[1].url,`https://api.supabase.com/v1/projects/${ref}/config/database/pooler`);
 assert.equal(calls[2].method,'POST');
 assert.equal(calls[3],'gate');
 assert.equal(calls[4].args[1],'query');assert.equal(calls[5],'gate');
 assert.match(calls[6].args[3],new RegExp(`^postgresql://cli_login_postgres\\.${ref}@${sessionPoolerHost.replaceAll('.','\\.')}:5432/postgres\\?sslmode=verify-full$`));
 assert.ok(!calls[6].args.some(value=>String(value).includes(`db.${ref}.supabase.co`)));
 assert.ok(!JSON.stringify(calls[6].args).includes(secret));
 assert.ok(!JSON.stringify(calls[6].args).includes(token));
});
test('accepts the documented provider response without an undocumented camelCase alias',async()=>{
 const {input}=fixture();input.request=async spec=>spec.method==='GET'
  ?primaryPoolerConfig({connectionString:undefined}).map(({connectionString,...entry})=>entry)
  :{role:'cli_login_postgres',password:secret,ttl_seconds:300};
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
});
for(const [name,change] of [
 ['wrong project',x=>x.projectRef='other'], ['wrong host',x=>x.host='localhost'],
 ['wrong phase',x=>x.phase='repair'], ['wrong version',x=>x.verifyContext=async()=>({cliVersion:'latest',effectiveConfigVerified:true})],
 ['unverified config',x=>x.verifyContext=async()=>({cliVersion:'2.120.0',effectiveConfigVerified:false})],
]) test(`rejects ${name} before request`,async()=>{
 const {input,calls}=fixture(); change(input); await assert.rejects(()=>runB2ExplicitConnection(input));
 assert.ok(!calls.some(x=>x?.url));
});
test('authentication failure stops once and hides remote message',async()=>{
 const {input,calls}=fixture(); input.execute=async spec=>{calls.push(spec);return {exitCode:1,stderr:secret+token};};
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(calls.filter(value=>value?.args?.[1]==='query').length,1);
 assert.equal(calls.filter(value=>value?.args?.[1]==='push').length,0);
});
test('readiness credential reflection is rejected immediately with a closed sanitized diagnostic',async()=>{
 const {input,calls}=fixture();let monotonic=0;
 input.monotonicClock=()=>{const value=monotonic;monotonic+=25;return value;};
 input.execute=async spec=>{calls.push(spec);return spec.args[1]==='query'
  ?{exitCode:28,stdout:'x',stderr:secret+token}:{exitCode:0,stdout:'{}'};};
 let captured;
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(captured.message,'B2_EXPLICIT_CONNECTION_FAILED');
 assert.equal(captured.stack,'Error: B2_EXPLICIT_CONNECTION_FAILED');
 assert.equal(Object.hasOwn(captured,'diagnostic'),false);
 const diagnostic=explicitConnection.readB2ExplicitConnectionDiagnostic(captured);
 assert.deepEqual(diagnostic,{phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'OUTPUT_INVALID',
  attempt:1,elapsedMs:25,exitCode:28,stdoutBytes:1,stderrBytes:Buffer.byteLength(secret+token)});
 assert.ok(Object.isFrozen(diagnostic));
 assert.doesNotMatch(JSON.stringify(diagnostic)+captured.stack,new RegExp(`${secret}|${token}`));
 assert.equal(calls.filter(value=>value?.args?.[1]==='query').length,1);
});
test('transport failure does not fall back or expose token',async()=>{
 const {input,calls}=fixture();let monotonic=0;input.monotonicClock=()=>{const value=monotonic;monotonic+=25;return value;};
 input.request=async spec=>{calls.push(spec);throw Error(token);};let captured;
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'POOLER_CONFIG',kind:'TRANSPORT',attempt:0,elapsedMs:25,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.equal(calls.length,2);
});
test('invalid successful readiness output is classified without retry or secret disclosure',async()=>{
 const {input}=fixture();let monotonic=0;let pushes=0;
 input.monotonicClock=()=>{const value=monotonic;monotonic+=25;return value;};
 input.execute=async spec=>{if(spec.args[1]==='query')return {exitCode:0,stdout:`not-json-${secret}`,stderr:''};
  pushes++;return {exitCode:0,stdout:'{}'};};
 let captured;await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:1,elapsedMs:25,
  exitCode:0,stdoutBytes:Buffer.byteLength(`not-json-${secret}`),stderrBytes:0});
 assert.equal(pushes,0);assert.doesNotMatch(JSON.stringify(captured),new RegExp(secret));
});
test('invalid subprocess exit-code shape is output invalid and never retried',async()=>{
 const {input,calls}=fixture();let monotonic=0;
 input.monotonicClock=()=>{const value=monotonic;monotonic+=25;return value;};
 input.execute=async spec=>{calls.push(spec);return {exitCode:'1',stdout:secret,stderr:token};};
 let captured;await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:1,elapsedMs:25,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.equal(calls.filter(value=>value?.args?.[1]==='query').length,1);
 assert.doesNotMatch(String(captured.stack),new RegExp(`${secret}|${token}`));
});
test('dry-run nonzero is classified after readiness without copying provider output',async()=>{
 const {input}=fixture();let monotonic=0;
 input.monotonicClock=()=>{const value=monotonic;monotonic+=25;return value;};
 input.execute=async spec=>spec.args[1]==='query'?{exitCode:0,stdout:'[{"ok":true}]',stderr:''}
  :{exitCode:19,stdout:'x',stderr:secret+token};
 let captured;await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 const diagnostic=explicitConnection.readB2ExplicitConnectionDiagnostic(captured);
 assert.deepEqual(diagnostic,{phase:'B2_EXPLICIT_CONNECTION',boundary:'DRY_RUN',kind:'EXIT_NONZERO',
  attempt:0,elapsedMs:25,exitCode:19,stdoutBytes:1,stderrBytes:Buffer.byteLength(secret+token)});
 assert.doesNotMatch(JSON.stringify(diagnostic)+captured.stack,new RegExp(`${secret}|${token}`));
});
test('diagnostic reader cannot be spoofed by properties, getters, or proxies',()=>{
 let inspected=0;const forged=Object.assign(new Error(secret),{diagnostic:{phase:'B2_EXPLICIT_CONNECTION'}});
 const getter=Object.defineProperty(new Error(secret),'diagnostic',{get(){inspected++;throw new Error(secret);}});
 const proxy=new Proxy(forged,{get(){inspected++;throw new Error(secret);},getPrototypeOf(){inspected++;throw new Error(secret);}});
 for(const value of [forged,getter,proxy,{},null])assert.equal(explicitConnection.readB2ExplicitConnectionDiagnostic(value),undefined);
 assert.equal(inspected,0);
});
for(const [name,providerResponse] of [
 ['missing PRIMARY',()=>primaryPoolerConfig({database_type:'READ_REPLICA'})],
 ['multiple PRIMARY',()=>[...primaryPoolerConfig(),...primaryPoolerConfig({identifier:'second'})]],
 ['wrong tenant',()=>{const value=primaryPoolerConfig()[0];const connection=value.connection_string.replace(ref,'wrongtenant');return [{...value,connection_string:connection,connectionString:connection}];}],
 ['missing tenant suffix',()=>{const value=primaryPoolerConfig()[0];const connection=value.connection_string.replace(`postgres.${ref}`,'postgres');return [{...value,db_user:'postgres',connection_string:connection,connectionString:connection}];}],
 ['lookalike pooler domain',()=>{const value=primaryPoolerConfig()[0];const host=`${sessionPoolerHost}.evil.invalid`;const connection=value.connection_string.replace(sessionPoolerHost,host);return [{...value,db_host:host,connection_string:connection,connectionString:connection}];}],
 ['different database',()=>{const value=primaryPoolerConfig()[0];const connection=value.connection_string.replace('/postgres','/other');return [{...value,db_name:'other',connection_string:connection,connectionString:connection}];}],
 ['real embedded password',()=>{const value=primaryPoolerConfig()[0];const connection=value.connection_string.replace('[YOUR-PASSWORD]','provider-secret');return [{...value,connection_string:connection,connectionString:connection}];}],
 ['unexpected query',()=>{const value=primaryPoolerConfig()[0];const connection=`${value.connection_string}?application_name=unsafe`;return [{...value,connection_string:connection,connectionString:connection}];}],
 ['divergent connection aliases',()=>primaryPoolerConfig({connectionString:'postgresql://different.invalid/postgres'})],
 ['non PostgreSQL scheme',()=>{const value=primaryPoolerConfig()[0];const connection=value.connection_string.replace('postgresql:','https:');return [{...value,connection_string:connection,connectionString:connection}];}],
 ['non-array response',()=>({database_type:'PRIMARY'})],
]) test(`rejects ${name} pooler config before mint or subprocess`,async()=>{
 const {input,calls}=fixture();let mints=0;let executions=0;
 input.request=async specification=>{calls.push(specification);if(specification.method==='GET')return providerResponse();mints++;return {role:'cli_login_postgres',password:secret,ttl_seconds:300};};
 input.execute=async()=>{executions++;return {exitCode:0,stdout:'{}'};};
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(mints,0);assert.equal(executions,0);assert.equal(calls.length,2);
});
test('rejects unexpected role without launching CLI',async()=>{
 const {input,calls}=fixture(); input.request=async spec=>{calls.push(spec);return spec.method==='GET'
  ?primaryPoolerConfig():{role:'postgres',password:secret,ttl_seconds:300};};
 await assert.rejects(()=>runB2ExplicitConnection(input)); assert.equal(calls.length,3);
});
test('apply preserves no dry-run and returns no child output',async()=>{
 const {input,calls}=fixture(); input.phase='apply'; input.execute=async spec=>{calls.push(spec);return {exitCode:0,stdout:spec.args[1]==='query'?'[{"ok":true}]':secret};};
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true});
 assert.ok(!calls[6].args.includes('--dry-run'));
});
test('rejects dry-run mismatch against existing manifest gate',async()=>{
 const {input}=fixture(); input.manifest.resources.migrations=[];
 await assert.rejects(()=>runB2ExplicitConnection(input));
});
test('transport and child specifications bound execution and forbid shell/redirects',async()=>{
 const {input,calls}=fixture(); await runB2ExplicitConnection(input);
 assert.equal(calls[1].redirect,'error'); assert.equal(calls[1].timeoutMs,15000);
 assert.equal(calls[2].redirect,'error'); assert.equal(calls[2].timeoutMs,15000);
 assert.equal(calls[4].shell,false); assert.equal(calls[4].timeoutMs,15000); assert.equal(calls[4].maxBuffer,65536);
 assert.equal(calls[6].shell,false); assert.equal(calls[6].timeoutMs,120000); assert.equal(calls[6].maxBuffer,1048576);
});
test('context rejection cannot mint role',async()=>{
 const {input,calls}=fixture(); input.verifyContext=async()=>{throw Error('expired authority');};
 await assert.rejects(()=>runB2ExplicitConnection(input)); assert.deepEqual(calls,[]);
});
for(const role of [null,{role:'cli_login_postgres',password:secret},{role:'cli_login_postgres',password:'',ttl_seconds:300},{role:'cli_login_postgres',password:'x\0y',ttl_seconds:300},{role:'cli_login_fixture',password:secret,ttl_seconds:300},{role:'cli_login_bad@host',password:secret,ttl_seconds:300},{role:'cli_login_postgres',password:secret,ttl_seconds:0},{role:'cli_login_postgres',password:secret,ttl_seconds:300.5}]) {
 test('invalid login-role response prevents subprocess',async()=>{
  const {input,calls}=fixture(); input.request=async spec=>{calls.push(spec);return spec.method==='GET'?primaryPoolerConfig():role;};
  await assert.rejects(()=>runB2ExplicitConnection(input)); assert.equal(calls.length,3);
 });
}
test('successful dry-run output containing credential is rejected',async()=>{
 const {input}=fixture(); input.execute=async spec=>({exitCode:0,stdout:spec.args[1]==='query'?'[{"ok":true}]':secret});
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
});
test('revalidates authority after mint and aborts changed context before execute',async()=>{
 const {input,calls}=fixture();let count=0;input.verifyContext=async()=>{count++;return {cliVersion:'2.120.0',effectiveConfigVerified:count===1};};let captured;
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'CONTEXT_INVALID',attempt:1,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.equal(count,2);assert.equal(calls.length,2);
});
test('revalidates authority after readiness and aborts before migration push',async()=>{
 const {input}=fixture();let gates=0;let probes=0;let pushes=0;
 input.verifyContext=async()=>({cliVersion:'2.120.0',effectiveConfigVerified:++gates<3});
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;return {exitCode:0,stdout:'[{"ok":true}]'};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(gates,3);assert.equal(probes,1);assert.equal(pushes,0);
});
test('retries only the read-only readiness probe with the same role before migration planning',async()=>{
 const {input}=fixture();let probes=0;let pushes=0;let mints=0;const waits=[];
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():(mints++,{role:'cli_login_postgres',password:secret,ttl_seconds:300});
 input.wait=async delay=>waits.push(delay);
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;if(probes===1)throw new Error(secret+token);
   return {exitCode:0,stdout:'[{"ok":true}]'};
  }
  pushes++;return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(mints,1);assert.equal(probes,2);assert.equal(pushes,1);assert.deepEqual(waits,[3000]);
});
test('does not inspect or remove network bans until the third classified connection refusal',async()=>{
 const {input,calls}=fixture();let probes=0;let pushes=0;let inventoryReads=0;
 const waits=[];const unbans=[];
 input.request=async spec=>{
  calls.push(spec);
  if(spec.method==='GET')return primaryPoolerConfig();
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:inventoryReads===1?['198.51.100.17']:[]};
  }
  if(spec.url.endsWith('/cli/login-role'))return {role:'cli_login_postgres',password:secret,ttl_seconds:300};
  if(spec.method==='DELETE'){unbans.push(spec);return {networkBanRemoved:true};}
  throw new Error('unexpected request');
 };
 input.wait=async delay=>waits.push(delay);
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;return probes<=3?{exitCode:1,stdout:'',stderr:'connection refused'}:{exitCode:0,stdout:'[{"ok":true}]'};
  }
  pushes++;return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,4);assert.equal(pushes,1);assert.deepEqual(waits,[3000,4500,6750]);
 assert.equal(unbans.length,1);
 assert.equal(unbans[0].url,`https://api.supabase.com/v1/projects/${ref}/network-bans`);
 assert.equal(unbans[0].method,'DELETE');assert.equal(unbans[0].redirect,'error');assert.equal(unbans[0].timeoutMs,15000);
 assert.deepEqual(unbans[0].headers,{Authorization:`Bearer ${token}`});
 assert.deepEqual(unbans[0].body,{ipv4_addresses:[],requester_ip:true});
 assert.equal(inventoryReads,2);
 assert.doesNotMatch(JSON.stringify(unbans),new RegExp(secret));
});
test('never unbans before the third nonzero readiness failure',async()=>{
 const {input}=fixture();let probes=0;let unbans=0;
 const baseRequest=input.request;
 input.request=async spec=>{if(spec.method==='DELETE'){unbans++;return {requesterUnbanned:true};}return baseRequest(spec);};
 input.execute=async spec=>spec.args[1]==='query'
  ?(++probes<=2?{exitCode:1,stdout:'',stderr:'connection refused'}:{exitCode:0,stdout:'[{"ok":true}]'})
  :{exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 await runB2ExplicitConnection(input);assert.equal(probes,3);assert.equal(unbans,0);
});
test('removes only one newly observed network ban and proves the exact readback before retrying readiness',async()=>{
 const {input}=fixture();let probes=0;let inventoryReads=0;const requests=[];
 input.request=async spec=>{
  requests.push(spec);
  if(spec.method==='GET')return primaryPoolerConfig();
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;
   if(inventoryReads===1)return {bannedIpv4Addresses:['198.51.100.17']};
   if(inventoryReads===2)return {bannedIpv4Addresses:[]};
   assert.fail('unexpected inventory read');
  }
  if(spec.url.endsWith('/cli/login-role'))return {
   role:'cli_login_postgres',password:secret,ttl_seconds:300,
  };
  if(spec.method==='DELETE')return {networkBanRemoved:true};
  assert.fail('unexpected request');
 };
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;
   if(probes<=3)return {exitCode:1,stdout:'',stderr:'connection refused'};
   return {exitCode:0,stdout:'[{"ok":true}]'};
  }
  return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',
   migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{
  complete:true,pending_versions:['20260102000000'],
 });
 const removals=requests.filter(spec=>spec.method==='DELETE');
 assert.equal(inventoryReads,2);assert.equal(removals.length,1);
 assert.deepEqual(removals[0].body,{ipv4_addresses:[],requester_ip:true});
});
test('a classified network restriction uses the same bounded requester-only reconciliation',async()=>{
 const {input}=fixture();let probes=0;let inventoryReads=0;let deletes=0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:inventoryReads===1?['198.51.100.17']:[]};
  }
  if(spec.method==='DELETE'){
   deletes++;assert.deepEqual(spec.body,{ipv4_addresses:[],requester_ip:true});
   return {networkBanRemoved:true};
  }
  return baseRequest(spec);
 };
 input.execute=async spec=>spec.args[1]==='query'
  ?(++probes<=3?{exitCode:1,stdout:'',stderr:'network restriction'}:{exitCode:0,stdout:'[{"ok":true}]'})
  :{exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,4);assert.equal(inventoryReads,2);assert.equal(deletes,1);
});
test('authentication rejection never triggers a network-ban mutation',async()=>{
 const {input}=fixture();let probes=0;let deletes=0;let inventoryReads=0;
 input.request=async spec=>{
  if(spec.method==='GET')return primaryPoolerConfig();
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:[]};
  }
  if(spec.url.endsWith('/cli/login-role'))return {
   role:'cli_login_postgres',password:secret,ttl_seconds:300,
  };
  if(spec.method==='DELETE'){deletes++;return {networkBanRemoved:true};}
  assert.fail('unexpected request');
 };
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;return {exitCode:1,stdout:'',stderr:'password authentication failed'};
  }
  assert.fail('push must not run');
 };
 let captured;
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);assert.equal(inventoryReads,0);assert.equal(deletes,0);
 assert.equal(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).readinessFailureClass,
  'AUTHENTICATION_REJECTED');
});
for(const [stderr,expectedClass] of [
 ['tenant or user not found','TENANT_OR_USER_NOT_FOUND'],
 ['dial tcp: no such host','DNS_FAILURE'],
 ['x509: certificate signed by unknown authority','TLS_FAILURE'],
 ['i/o timeout','NETWORK_TIMEOUT'],
 ['unrecognized provider failure','UNCLASSIFIED'],
 ['connection refused; password authentication failed','UNCLASSIFIED'],
 ['network restriction; tls certificate failure','UNCLASSIFIED'],
])test(`readiness class ${expectedClass} for sanitized stderr never mutates network bans`,async()=>{
 const {input}=fixture();let probes=0;let inventoryReads=0;let deletes=0;let captured;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){inventoryReads++;return {bannedIpv4Addresses:['198.51.100.17']};}
  if(spec.method==='DELETE'){deletes++;return {networkBanRemoved:true};}
  return baseRequest(spec);
 };
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr};}
  assert.fail('push must not run');
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);assert.equal(inventoryReads,0);assert.equal(deletes,0);
 const diagnostic=explicitConnection.readB2ExplicitConnectionDiagnostic(captured);
 assert.equal(diagnostic.readinessFailureClass,expectedClass);
 assert.equal(diagnostic.reconciliation,undefined);
 assert.doesNotMatch(JSON.stringify(diagnostic),/198\.51\.100\.17|test-management-token|temporary-test-password/);
});
test('empty network-ban inventory is fail-closed and inspected only once',async()=>{
 const {input}=fixture();let probes=0;let inventoryReads=0;let deletes=0;let captured;
 input.monotonicClock=()=>0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){inventoryReads++;return {bannedIpv4Addresses:[]};}
  if(spec.method==='DELETE'){deletes++;return {networkBanRemoved:true};}
  return baseRequest(spec);
 };
 input.execute=async spec=>spec.args[1]==='query'
  ?(probes++,{exitCode:1,stdout:'',stderr:'connection refused'}):assert.fail('push must not run');
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);assert.equal(inventoryReads,1);assert.equal(deletes,0);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).reconciliation,{
  attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'NO_MATCH',lastHttpStatus:null,lastElapsedMs:0,
 });
});
test('explicit network-ban deletion failure is best-effort and cannot replace a successful readiness proof',async()=>{
 const {input}=fixture();let probes=0;let unbans=0;let pushes=0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve'))return {bannedIpv4Addresses:['198.51.100.17']};
  if(spec.method==='DELETE'){unbans++;throw new Error(secret+token);}return baseRequest(spec);
 };
 input.execute=async spec=>{
  if(spec.args[1]==='query')return ++probes<=3?{exitCode:1,stdout:'',stderr:'connection refused'}:{exitCode:0,stdout:'[{"ok":true}]'};
  pushes++;return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(unbans,1);assert.equal(probes,4);assert.equal(pushes,1);
});
test('ambiguous network-ban inventory never broadens to multiple address deletion',async()=>{
 const {input}=fixture();let probes=0;let inventoryReads=0;const unbans=[];
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:['198.51.100.17','203.0.113.10']};
  }
  if(spec.method==='DELETE'){unbans.push(spec);return {networkBanRemoved:true};}return baseRequest(spec);
 };
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(probes,9);assert.equal(inventoryReads,1);assert.equal(unbans.length,0);
});
test('terminal readiness diagnostic reports exact single-ban reconciliation without sensitive data',async()=>{
 const {input}=fixture();let captured;let probes=0;let unbans=0;let inventoryReads=0;
 input.monotonicClock=()=>0;
 input.request=explicitConnection.createB2HttpAdapter({fetchImpl:async(url,options)=>{
  if(options.method==='GET')return new Response(JSON.stringify(primaryPoolerConfig()),{status:200});
  if(url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return new Response(JSON.stringify({
    banned_ipv4_addresses:inventoryReads%2===1?['198.51.100.17']:[]}),{status:201});
  }
  if(url.endsWith('/cli/login-role'))return new Response(JSON.stringify({
   role:'cli_login_postgres',password:secret,ttl_seconds:300}),{status:201});
  unbans++;return new Response(null,{status:200});
 }});
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);assert.equal(unbans,1);assert.equal(inventoryReads,2);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:9,elapsedMs:0,
  exitCode:1,stdoutBytes:0,stderrBytes:Buffer.byteLength('connection refused'),
  readinessFailureClass:'CONNECTION_REFUSED',
  reconciliation:{attempted:1,succeeded:1,failed:0,skippedBudget:0,lastOutcome:'SUCCESS',lastHttpStatus:200,lastElapsedMs:0},
  terminalBudgetExhausted:false,
 });
 assert.doesNotMatch(JSON.stringify(explicitConnection.readB2ExplicitConnectionDiagnostic(captured)),new RegExp(secret));
});
test('terminal readiness diagnostic reports rejected inventory retrieval without provider body',async()=>{
 const {input}=fixture();let captured;let probes=0;
 input.monotonicClock=()=>0;
 const adapter=explicitConnection.createB2HttpAdapter({fetchImpl:async(url,options)=>{
  if(options.method==='GET')return new Response(JSON.stringify(primaryPoolerConfig()),{status:200});
  if(url.endsWith('/cli/login-role'))return new Response(JSON.stringify({role:'cli_login_postgres',password:secret,ttl_seconds:300}),{status:201});
  return new Response('SYNTHETIC_SECRET_MARKER',{status:403});
 }});
 input.request=adapter;
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:9,elapsedMs:0,
  exitCode:1,stdoutBytes:0,stderrBytes:Buffer.byteLength('connection refused'),
  readinessFailureClass:'CONNECTION_REFUSED',
  reconciliation:{attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'HTTP_REJECTED',lastHttpStatus:403,lastElapsedMs:0},
  terminalBudgetExhausted:false,
 });
 assert.doesNotMatch(JSON.stringify(explicitConnection.readB2ExplicitConnectionDiagnostic(captured)),/SYNTHETIC_SECRET_MARKER/);
});
test('terminal readiness diagnostic reports transport reconciliation failures without exception text',async()=>{
 const {input}=fixture();let captured;
 input.monotonicClock=()=>0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve'))return {bannedIpv4Addresses:['198.51.100.17']};
  if(spec.method==='DELETE')throw new Error(`SYNTHETIC_SECRET_MARKER${secret}${token}`);
  return baseRequest(spec);
 };
 input.execute=async spec=>{if(spec.args[1]==='query')return {exitCode:1,stdout:'',stderr:'connection refused'};assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(captured.message,'B2_EXPLICIT_CONNECTION_FAILED');
 assert.equal(captured.stack,'Error: B2_EXPLICIT_CONNECTION_FAILED');
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:9,elapsedMs:0,
  exitCode:1,stdoutBytes:0,stderrBytes:Buffer.byteLength('connection refused'),
  readinessFailureClass:'CONNECTION_REFUSED',
  reconciliation:{attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'TRANSPORT',lastHttpStatus:null,lastElapsedMs:0},
  terminalBudgetExhausted:false,
 });
 assert.doesNotMatch(JSON.stringify(explicitConnection.readB2ExplicitConnectionDiagnostic(captured)),new RegExp(`SYNTHETIC_SECRET_MARKER|${secret}|${token}`));
});
test('terminal readiness diagnostic rejects malformed reconciliation success as output invalid',async()=>{
 const {input}=fixture();let captured;
 input.monotonicClock=()=>0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve'))return {bannedIpv4Addresses:['198.51.100.17']};
  if(spec.method==='DELETE')return {networkBanRemoved:false};
  return baseRequest(spec);
 };
 input.execute=async spec=>spec.args[1]==='query'
  ?{exitCode:1,stdout:'',stderr:'connection refused'}:assert.fail('push must not run');
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).reconciliation,{
  attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'OUTPUT_INVALID',lastHttpStatus:null,lastElapsedMs:0,
 });
});
test('a readback mismatch permits at most one delete across all readiness failures',async()=>{
 const {input}=fixture();let captured;let unbans=0;let inventoryReads=0;
 input.monotonicClock=()=>0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:['198.51.100.17']};
  }
  if(spec.method==='DELETE'){unbans++;return {networkBanRemoved:true};}
  return baseRequest(spec);
 };
 input.execute=async spec=>spec.args[1]==='query'
  ?{exitCode:1,stdout:'',stderr:'connection refused'}:assert.fail('push must not run');
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(unbans,1);assert.equal(inventoryReads,2);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).reconciliation,{
  attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'READBACK_MISMATCH',lastHttpStatus:200,lastElapsedMs:0,
 });
});
for(const [name,responses,expectedDeletes] of [
 ['ambiguous inventory',[
  '{"banned_ipv4_addresses":["198.51.100.17","203.0.113.10"],"banned_ipv4_addresses":["198.51.100.17"]}',
 ],0],
 ['ambiguous readback',[
  '{"banned_ipv4_addresses":["198.51.100.17"]}',
  '{"banned_ipv4_addresses":["198.51.100.17"],"banned_ipv4_address\\u0065s":[]}',
 ],1],
])test(`${name} with duplicate JSON keys never becomes a successful reconciliation`,async()=>{
 const {input}=fixture();let captured;let probes=0;let reads=0;let deletes=0;let pushes=0;
 input.monotonicClock=()=>0;
 input.request=explicitConnection.createB2HttpAdapter({fetchImpl:async(url,options)=>{
  if(options.method==='GET')return new Response(JSON.stringify(primaryPoolerConfig()),{status:200});
  if(url.endsWith('/cli/login-role'))return new Response(JSON.stringify({
   role:'cli_login_postgres',password:secret,ttl_seconds:300}),{status:201});
  if(url.endsWith('/network-bans/retrieve'))return new Response(responses[Math.min(reads++,responses.length-1)],{status:201});
  deletes++;return new Response(null,{status:200});
 }});
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,9);assert.equal(deletes,expectedDeletes);assert.equal(pushes,0);
 assert.equal(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).reconciliation.lastOutcome,'OUTPUT_INVALID');
});
test('a later terminal readiness output failure retains prior reconciliation telemetry',async()=>{
 const {input}=fixture();let captured;let probes=0;let inventoryReads=0;
 input.monotonicClock=()=>0;
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:inventoryReads===1?['198.51.100.17']:[]};
  }
  if(spec.method==='DELETE')return {networkBanRemoved:true};
  return baseRequest(spec);
 };
 input.execute=async spec=>{
  if(spec.args[1]!=='query')assert.fail('push must not run');
  probes++;return probes<4?{exitCode:1,stdout:'',stderr:'connection refused'}
   :{exitCode:0,stdout:`invalid-${secret}`,stderr:''};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,4);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'OUTPUT_INVALID',attempt:4,elapsedMs:0,
  exitCode:0,stdoutBytes:Buffer.byteLength(`invalid-${secret}`),stderrBytes:0,
  reconciliation:{attempted:1,succeeded:1,failed:0,skippedBudget:0,lastOutcome:'SUCCESS',lastHttpStatus:200,lastElapsedMs:0},
  terminalBudgetExhausted:false,
 });
 assert.doesNotMatch(JSON.stringify(explicitConnection.readB2ExplicitConnectionDiagnostic(captured)),new RegExp(secret));
});
test('a completed reconciliation records intent and result before a later dry-run failure',async()=>{
 const {input}=fixture();let captured;let probes=0;let inventoryReads=0;const records=[];
 input.monotonicClock=()=>0;
 input.recordNetworkReconciliation=async evidence=>records.push(evidence);
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){
   inventoryReads++;return {bannedIpv4Addresses:inventoryReads===1?['198.51.100.17']:[]};
  }
  if(spec.method==='DELETE')return {networkBanRemoved:true};
  return baseRequest(spec);
 };
 input.execute=async spec=>{
  if(spec.args[1]==='query')return ++probes<=3?{exitCode:1,stdout:'',stderr:'connection refused'}:{exitCode:0,stdout:'[{"ok":true}]'};
  return {exitCode:1,stdout:'',stderr:'synthetic dry-run failure'};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(explicitConnection.readB2ExplicitConnectionDiagnostic(captured).boundary,'DRY_RUN');
 assert.deepEqual(records,[
  {schema_version:1,phase:'dry-run',state:'DELETE_INTENT',readiness_attempt:3},
  {schema_version:1,phase:'dry-run',state:'COMPLETE',readiness_attempt:3,reconciliation:{attempted:1,succeeded:1,failed:0,skippedBudget:0,lastOutcome:'SUCCESS',lastHttpStatus:200,lastElapsedMs:0}},
 ]);
 assert.doesNotMatch(JSON.stringify(records),new RegExp(`${secret}|${token}|198\\.51\\.100\\.17`));
});
test('failure to persist reconciliation intent prevents the provider mutation',async()=>{
 const {input}=fixture();let probes=0;let deletes=0;let inventoryReads=0;let captured;
 input.monotonicClock=()=>0;
 input.recordNetworkReconciliation=async()=>{throw new Error('synthetic evidence failure');};
 const baseRequest=input.request;
 input.request=async spec=>{
  if(spec.url.endsWith('/network-bans/retrieve')){inventoryReads++;return {bannedIpv4Addresses:['198.51.100.17']};}
  if(spec.method==='DELETE'){deletes++;return {networkBanRemoved:true};}
  return baseRequest(spec);
 };
 input.execute=async spec=>spec.args[1]==='query'
  ?(probes++,{exitCode:1,stdout:'',stderr:'connection refused'}):assert.fail('push must not run');
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,3);assert.equal(inventoryReads,1);assert.equal(deletes,0);
 const diagnostic=explicitConnection.readB2ExplicitConnectionDiagnostic(captured);
 assert.equal(diagnostic.boundary,'READINESS');assert.equal(diagnostic.kind,'CONTEXT_INVALID');
 assert.doesNotMatch(JSON.stringify(diagnostic),/synthetic evidence failure/);
});
test('terminal readiness diagnostic distinguishes budget-skipped reconciliation',async()=>{
 const {input}=fixture();let now=0;let captured;let probes=0;let unbans=0;
 input.clock=()=>now;input.monotonicClock=()=>0;
 input.request=async spec=>{
  if(spec.method==='GET')return primaryPoolerConfig();
  if(spec.method==='POST')return {role:'cli_login_postgres',password:secret,ttl_seconds:160};
   if(spec.method==='DELETE'){unbans++;return {networkBanRemoved:true};}
  throw new Error('unexpected request');
 };
 input.wait=async delay=>{now+=Math.ceil(delay);};
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,5);assert.equal(unbans,0);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:5,elapsedMs:0,
  exitCode:1,stdoutBytes:0,stderrBytes:Buffer.byteLength('connection refused'),
  readinessFailureClass:'CONNECTION_REFUSED',
  reconciliation:{attempted:0,succeeded:0,failed:0,skippedBudget:1,lastOutcome:'SKIPPED_BUDGET',lastHttpStatus:null,lastElapsedMs:0},
  terminalBudgetExhausted:true,
 });
});
test('later readiness failures preserve the single provider rejection without retrying mutation',async()=>{
 const {input}=fixture();let now=0;let captured;let probes=0;let inventoryRequests=0;
 input.clock=()=>now;input.monotonicClock=()=>0;
 input.request=explicitConnection.createB2HttpAdapter({fetchImpl:async(url,options)=>{
  if(options.method==='GET')return new Response(JSON.stringify(primaryPoolerConfig()),{status:200});
  if(url.endsWith('/cli/login-role'))return new Response(JSON.stringify({
   role:'cli_login_postgres',password:secret,ttl_seconds:199}),{status:201});
  if(url.endsWith('/network-bans/retrieve')){
   inventoryRequests++;return new Response('SYNTHETIC_SECRET_MARKER',{status:403});
  }
  assert.fail('unexpected provider request');
 }});
 input.wait=async delay=>{now+=Math.ceil(delay);};
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;return {exitCode:1,stdout:'',stderr:'connection refused'};}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.equal(probes,7);assert.equal(inventoryRequests,1);
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:7,elapsedMs:0,
  exitCode:1,stdoutBytes:0,stderrBytes:Buffer.byteLength('connection refused'),
  readinessFailureClass:'CONNECTION_REFUSED',
  reconciliation:{attempted:1,succeeded:0,failed:1,skippedBudget:0,lastOutcome:'HTTP_REJECTED',lastHttpStatus:403,lastElapsedMs:0},
  terminalBudgetExhausted:true,
 });
 assert.doesNotMatch(JSON.stringify(explicitConnection.readB2ExplicitConnectionDiagnostic(captured)),/SYNTHETIC_SECRET_MARKER/);
});
test('local spawn failures never trigger a provider security mutation',async()=>{
 const {input}=fixture();let unbans=0;let probes=0;
 const baseRequest=input.request;
 input.request=async spec=>{if(spec.method==='DELETE'){unbans++;return {networkBanRemoved:true};}return baseRequest(spec);};
 input.execute=async spec=>{if(spec.args[1]==='query'){probes++;throw new Error(secret+token);}assert.fail('push must not run');};
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(probes,9);assert.equal(unbans,0);
});
test('rejects a readiness response that does not prove the exact role and database contract',async()=>{
 const {input}=fixture();let pushes=0;input.execute=async spec=>{
  if(spec.args[1]==='query')return {exitCode:0,stdout:'[{"ok":false}]'};
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(pushes,0);
});
for(const stdout of ['{}','[]','[{"ok":true,"extra":false}]','[{"ok":"true"}]','[{"ok":true},{"ok":true}]']) {
 test('rejects hostile readiness JSON before migration push',async()=>{
  const {input}=fixture();let pushes=0;
  input.execute=async spec=>{
   if(spec.args[1]==='query')return {exitCode:0,stdout};
   pushes++;return {exitCode:0,stdout:'{}'};
  };
  await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
  assert.equal(pushes,0);
 });
}
test('fails closed before push when the temporary role cannot retain the full push budget',async()=>{
 const {input}=fixture();let now=0;let pushes=0;let probes=0;
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:130};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;now=6000;return {exitCode:0,stdout:'[{"ok":true}]'};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 let captured;await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXPIRY_BUDGET',attempt:1,elapsedMs:0,
  exitCode:null,stdoutBytes:0,stderrBytes:0});
 assert.equal(probes,0);assert.equal(pushes,0);
});
test('accounts for probe duration and refuses to start push inside the expiry reserve',async()=>{
 const {input}=fixture();let now=0;let pushes=0;let probes=0;
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:150};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;now=26000;return {exitCode:0,stdout:'[{"ok":true}]'};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(probes,1);assert.equal(pushes,0);
});
test('does not sleep into the reserved push window after a failed probe',async()=>{
 const {input}=fixture();let now=0;let pushes=0;let probes=0;let waits=0;
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:150};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;now=13000;return {exitCode:1,stdout:''};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 input.wait=async()=>{waits++;};
 await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
 assert.equal(probes,1);assert.equal(waits,0);assert.equal(pushes,0);
});
test('uses the remaining safe readiness budget instead of discarding a viable final probe',async()=>{
 const {input}=fixture();let now=0;let probes=0;let pushes=0;const timeouts=[];const deadlines=[];const notBefore=[];
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:150};
 input.wait=async delay=>{assert.equal(delay,3000);now+=delay;};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;timeouts.push(spec.timeoutMs);deadlines.push(spec.deadlineMs);notBefore.push(spec.notBeforeMs);
   if(probes===1){now=10000;return {exitCode:28,stdout:'x',stderr:'yy'};}
   now=14000;return {exitCode:0,stdout:'[{"ok":true}]'};
  }
  pushes++;deadlines.push(spec.deadlineMs);notBefore.push(spec.notBeforeMs);return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,2);assert.equal(pushes,1);assert.deepEqual(timeouts,[10000,10000]);
 assert.deepEqual(deadlines,[12000,25000,145000]);
 assert.deepEqual(notBefore,[0,13000,14000]);
});
test('reserves one bounded retry when a 150-second role consumes the first readiness timeout',async()=>{
 const {input}=fixture();let now=0;let probes=0;let pushes=0;const timeouts=[];
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:150};
 input.wait=async delay=>{assert.equal(delay,3000);now+=delay;};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;timeouts.push(spec.timeoutMs);now+=spec.timeoutMs;
   return probes===1?{exitCode:28,stdout:'x',stderr:'yy'}:{exitCode:0,stdout:'[{"ok":true}]'};
  }
  pushes++;return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,2);assert.equal(pushes,1);assert.deepEqual(timeouts,[10000,10000]);
});
test('allocates the full 150-second transition headroom after positive role-mint latency',async()=>{
 const {input}=fixture();let now=0;let contextChecks=0;let probes=0;let pushes=0;let waits=0;
 const timeouts=[];
 input.clock=()=>now;
 input.verifyContext=async()=>{contextChecks++;if(contextChecks>1)now+=1;
  return {cliVersion:'2.120.0',effectiveConfigVerified:true};};
 input.request=async spec=>{
  if(spec.method==='GET')return primaryPoolerConfig();
  now+=251;return {role:'cli_login_postgres',password:secret,ttl_seconds:150};
 };
 input.wait=async delay=>{assert.equal(delay,3000);waits++;now+=delay;};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;timeouts.push(spec.timeoutMs);now+=spec.timeoutMs;
   return probes===1?{exitCode:28,stdout:'x',stderr:'yy'}:{exitCode:0,stdout:'[{"ok":true}]'};
  }
  pushes++;return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,2);assert.equal(waits,1);assert.equal(pushes,1);
 assert.ok(timeouts.every(timeout=>Number.isSafeInteger(timeout)&&timeout>=10000));
});
test('normalizes every exponential readiness retry delay to a safe integer',async()=>{
 const {input}=fixture();let now=0;let probes=0;const waits=[];
 input.clock=()=>now;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig()
  :{role:'cli_login_postgres',password:secret,ttl_seconds:300};
 input.wait=async delay=>{waits.push(delay);now+=delay;};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){
   probes++;return probes<6?{exitCode:28,stdout:'x',stderr:'yy'}:{exitCode:0,stdout:'[{"ok":true}]'};
  }
  return {exitCode:0,stdout:JSON.stringify({dryRun:true,message:'ok',migrations:['20260102000000_b2.sql'],roles:[],seeds:[],upToDate:false})};
 };
 assert.deepEqual(await runB2ExplicitConnection(input),{complete:true,pending_versions:['20260102000000']});
 assert.equal(probes,6);assert.equal(waits.length,5);
 assert.ok(waits.every(delay=>Number.isSafeInteger(delay)));
 assert.equal(waits[4],15188);
});
test('preserves the last sanitized readiness failure when no safe retry budget remains',async()=>{
 const {input}=fixture();let now=0;let probes=0;let pushes=0;
 input.clock=()=>now;
 input.monotonicClock=()=>0;
 input.request=async spec=>spec.method==='GET'?primaryPoolerConfig():{role:'cli_login_postgres',password:secret,ttl_seconds:150};
 input.wait=async delay=>{now+=delay;};
 input.execute=async spec=>{
  if(spec.args[1]==='query'){probes++;now=13000;return {exitCode:28,stdout:'x',stderr:'yy'};}
  pushes++;return {exitCode:0,stdout:'{}'};
 };
 let captured;await assert.rejects(()=>runB2ExplicitConnection(input),error=>{captured=error;return true;});
 assert.deepEqual(explicitConnection.readB2ExplicitConnectionDiagnostic(captured),{
  phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'EXIT_NONZERO',attempt:1,elapsedMs:0,
  exitCode:28,stdoutBytes:1,stderrBytes:2,readinessFailureClass:'UNCLASSIFIED'});
 assert.equal(probes,1);assert.equal(pushes,0);
});
for(const values of [[NaN],[0,-1],[0,0.5]]) {
 test('rejects an invalid or regressing role-lifetime clock before mutation',async()=>{
  const {input}=fixture();let index=0;let executions=0;
  input.clock=()=>values[Math.min(index++,values.length-1)];
  input.execute=async()=>{executions++;return {exitCode:0,stdout:'[{"ok":true}]'};};
  await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
  assert.equal(executions,0);
 });
}
for(const stdout of ['not-json','x'.repeat(65537),`[{"ok":true,"echo":"${secret}"}]`,`[{"ok":true,"echo":"${token}"}]`]) {
 test('rejects malformed, oversized or credential-bearing readiness output',async()=>{
  const {input}=fixture();let pushes=0;
  input.execute=async spec=>{
   if(spec.args[1]==='query')return {exitCode:0,stdout};
   pushes++;return {exitCode:0,stdout:'{}'};
  };
  await assert.rejects(()=>runB2ExplicitConnection(input),{message:'B2_EXPLICIT_CONNECTION_FAILED'});
  assert.equal(pushes,0);
 });
}

test('B2 single-function launch calls the existing closed CLI exactly once', async () => {
  const calls = [];
  const binaryPath = resolve('fixture-binary');
  const repositoryRoot = resolve('fixture-repository');
  const request = { projectRef: ref, binaryPath, repositoryRoot, token, name: 'ai-handoff',
    execute: async specification => { calls.push(specification); return { exitCode: 0 }; } };
  const launch = explicitConnection.prepareB2FunctionLaunch(request);
  assert.deepEqual(calls, []);
  assert.deepEqual(await launch(), { exitCode: 0 });
  assert.deepEqual(calls, [{ executable: binaryPath, cwd: repositoryRoot,
    args: ['functions', 'deploy', 'ai-handoff', '--project-ref', ref, '--use-api'],
    env: { SUPABASE_ACCESS_TOKEN: token }, shell: false, timeoutMs: 120_000, maxBuffer: 1_048_576 }]);
  await assert.rejects(launch, { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  for (const invalid of [{ name: '../ai-handoff' }, { name: 'process_dag_reward' },
    { projectRef: 'q'.repeat(20) }, { binaryPath: 'untrusted-cli' }]) {
    assert.throws(() => explicitConnection.prepareB2FunctionLaunch({ ...request, ...invalid }),
      { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  assert.equal(calls.length, 1);
});

function individualFunctionFixture() {
  const name = 'ai-handoff';
  const contract = { name, verify_jwt: false, source_sha256: 'a'.repeat(64), config_sha256: 'b'.repeat(64) };
  const before = { slug: name, status: 'ACTIVE', verify_jwt: false, version: 4, ezbr_sha256: '1'.repeat(64) };
  const collateral = { slug: 'process_dag_reward', status: 'ACTIVE', verify_jwt: true,
    version: 9, ezbr_sha256: '2'.repeat(64) };
  const after = { ...before, version: 5, ezbr_sha256: '3'.repeat(64) };
  const providerRow = { ...after, id: '01010101-0202-0303-0404-050505050505' };
  const plan = explicitConnection.planB2FunctionStage({ beforeRows: [collateral, before], contract });
  const proof = { name, version: 5, verifyJwt: false, sourceSha256: contract.source_sha256,
    providerPackageSha256: after.ezbr_sha256 };
  return { plan, contract, before, collateral, after, providerRow, proof };
}

test('B2 per-function recovery reads the exact provider version and package before issuing a receipt', async () => {
  const { plan, contract, before, collateral, after, providerRow, proof } = individualFunctionFixture();
  assert.equal(plan.expectedVersion, 5);
  assert.deepEqual(plan.beforeInventory, [before, collateral]);
  let fetches = 0;
  let readbacks = 0;
  const result = await explicitConnection.reconcileB2FunctionStage({ plan, readRows: async () => {
    fetches += 1;
    return fetches === 1 ? [providerRow, collateral] : [collateral, providerRow];
  }, readback: async input => {
    readbacks += 1;
    assert.strictEqual(input.inventoryRow, providerRow);
    assert.equal(input.expectedVersion, 5);
    return proof;
  } });
  assert.deepEqual(result, { state: 'VERIFIED', receipt: { name: contract.name, before, after,
    sourceSha256: contract.source_sha256, configSha256: contract.config_sha256 } });
  assert.equal(readbacks, 1);
  assert.equal(fetches, 2);
});

test('Native Edge proof persists exact decoded identity and rejects invalid or missing evidence', async () => {
  const { plan, collateral, providerRow, proof } = individualFunctionFixture();
  const archiveReadback = { schemaVersion: 1, representation: 'PROVIDER_DECODED_ESZIP',
    decodedSha256: '4'.repeat(64), decodedSize: 1024, providerDeclaredEzbrSha256: proof.providerPackageSha256,
    providerDeclaredEzbrSize: 512, deploymentId: 'aewwdlvbwpczqyvkwvvj_' + providerRow.id + '_5' };
  const request = { plan, providerNativeArchiveProof: true, readRows: async () => [providerRow, collateral] };
  const result = await explicitConnection.reconcileB2FunctionStage({ ...request,
    readback: async () => ({ ...proof, archiveReadback }) });
  assert.deepEqual(result.receipt.archiveReadback, archiveReadback);
  const context = { providerPackageSha256: proof.providerPackageSha256, version: 5, functionId: providerRow.id };
  const exact = explicitConnection.verifyB2FunctionArchiveReadback({ ...archiveReadback,
    representation: 'EXACT_EZBR_AND_DECODED' }, context);
  assert.deepEqual(explicitConnection.verifyB2FunctionArchiveReadbackMatch(exact, archiveReadback), exact);
  assert.deepEqual(explicitConnection.verifyB2FunctionArchiveReadbackMatch(archiveReadback, exact), archiveReadback);
  assert.throws(() => explicitConnection.verifyB2FunctionArchiveReadbackMatch(archiveReadback,
    { ...exact, decodedSha256: '0'.repeat(64) }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  const legacyExact = { ...exact, providerDeclaredEzbrSize: null };
  assert.deepEqual(explicitConnection.verifyB2FunctionArchiveReadback(legacyExact, context), legacyExact);
  for (const changed of [undefined, { ...archiveReadback, representation: 'EXACT_EZBR' },
    { ...archiveReadback, schemaVersion: 2 }, { ...archiveReadback, decodedSha256: '' },
    { ...archiveReadback, decodedSize: 32 * 1024 * 1024 + 1 }, { ...archiveReadback, providerDeclaredEzbrSize: null },
    { ...archiveReadback, providerDeclaredEzbrSize: 8 * 1024 * 1024 + 1 },
    { ...archiveReadback, providerDeclaredEzbrSha256: 'a'.repeat(64) },
    { ...archiveReadback, deploymentId: 'aewwdlvbwpczqyvkwvvj_' + providerRow.id + '_6' },
    { ...archiveReadback, deploymentId: 'aewwdlvbwpczqyvkwvvj_11111111-1111-1111-1111-111111111111_5' },
    { ...archiveReadback, extra: true }]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ ...request,
      readback: async () => ({ ...proof, archiveReadback: changed }) }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  await assert.rejects(explicitConnection.reconcileB2FunctionStage({ ...request, providerNativeArchiveProof: false,
    readback: async () => ({ ...proof, archiveReadback }) }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
});

test('B2 per-function recovery keeps an unchanged provider state unresolved', async () => {
  const { plan, before, collateral } = individualFunctionFixture();
  const result = await explicitConnection.reconcileB2FunctionStage({ plan, readRows: async () => [before, collateral],
    readback: async () => assert.fail('unchanged target must not produce a readback receipt') });
  assert.deepEqual(result, { state: 'UNCHANGED' });
});

test('B2 per-function recovery rejects collateral drift and unreviewed target changes', async () => {
  const { plan, before, collateral, after, proof } = individualFunctionFixture();
  for (const rows of [[after], [after, { ...collateral, verify_jwt: false }],
    [after, { ...collateral, ezbr_sha256: '9'.repeat(64) }], [after, collateral, collateral],
    [after, collateral, { ...collateral, slug: 'undeclared-function' }],
    [{ ...after, version: 6 }, collateral], [{ ...after, ezbr_sha256: before.ezbr_sha256 }, collateral]]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, readRows: async () => rows,
      readback: async () => assert.fail('divergent inventory must not reach package readback') }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  for (const invalid of [{ version: 6 }, { providerPackageSha256: '4'.repeat(64) }, { sourceSha256: '5'.repeat(64) }]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, readRows: async () => [after, collateral],
      readback: async () => ({ ...proof, ...invalid }) }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  let requests = 0;
  await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan,
    readRows: async () => [after, requests++ === 0 ? collateral : { ...collateral, version: 10 }],
    readback: async () => proof }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
});

test('B2 per-function plan permits one initial worker deployment and rejects any other unplanned enrollment', () => {
  const { before, collateral, contract } = individualFunctionFixture();
  const worker = explicitConnection.planB2FunctionStage({ beforeRows: [before, collateral],
    contract: { ...contract, name: 'process-scheduled-publications' } });
  assert.equal(worker.expectedVersion, 1);
  assert.equal(worker.before, null);
  assert.throws(() => explicitConnection.planB2FunctionStage({ beforeRows: [collateral], contract }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  assert.throws(() => explicitConnection.planB2FunctionStage({ beforeRows: [before, before], contract }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  assert.throws(() => explicitConnection.planB2FunctionStage({ beforeRows: [before, collateral],
    contract: { ...contract, name: collateral.slug, verify_jwt: collateral.verify_jwt } }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
});

test('B2 per-function inventory rejects malformed provider slugs without widening deployment scope', () => {
  const { before, collateral, contract } = individualFunctionFixture();
  for (const slug of ['', '_leading', '-leading', 'Process_dag_reward', 'process/dag_reward',
    'process dag reward', 'process_dag_reward..', 'é', 'a'.repeat(64)]) {
    assert.throws(() => explicitConnection.planB2FunctionStage({
      beforeRows: [before, { ...collateral, slug }], contract,
    }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
});

function adoptedAiHandoffFixture() {
  const adoption = B2_AI_HANDOFF_V42_ADOPTION;
  const { contract, before, collateral } = individualFunctionFixture();
  const prior = { ...before, version: adoption.plannedVersion - 1 };
  const plan = explicitConnection.planB2FunctionStage({ beforeRows: [prior, collateral], contract });
  const after = { ...prior, version: adoption.observedVersion, ezbr_sha256: adoption.providerPackageSha256 };
  const providerRow = { ...after, id: adoption.functionId, updated_at: Date.parse(adoption.updatedAt) };
  const proof = { name: contract.name, version: adoption.observedVersion, verifyJwt: adoption.verifyJwt,
    sourceSha256: contract.source_sha256, providerPackageSha256: adoption.providerPackageSha256,
    adoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256, evidenceSha256: adoption.evidenceSha256 };
  return { adoption, plan, contract, prior, collateral, after, providerRow, proof };
}

test('B2 exact ai-handoff v42 adoption reconciles the original v41 plan and retains complete collateral', async () => {
  const { adoption, plan, contract, prior, collateral, after, providerRow, proof } = adoptedAiHandoffFixture();
  assert.equal(plan.expectedVersion, 41);
  for (const row of [providerRow, { ...providerRow, updated_at: adoption.updatedAt, import_map: adoption.importMap,
    entrypoint_path: adoption.entrypointPath, source_sha256: adoption.providerSourceSha256 },
  { ...providerRow, updated_at: adoption.updatedAt, import_map: adoption.importMap,
    entrypoint_path: 'file://' + adoption.entrypointPath, source_sha256: adoption.providerSourceSha256 }]) {
    let reads = 0;
    let readbacks = 0;
    const result = await explicitConnection.reconcileB2FunctionStage({ plan, adoption,
      readRows: async () => { reads++; return [collateral, row]; },
      readback: async input => {
        readbacks++;
        assert.strictEqual(input.inventoryRow, row);
        assert.equal(input.expectedVersion, 42);
        assert.deepEqual(input.adoption, adoption);
        return proof;
      } });
    assert.deepEqual(result, { state: 'VERIFIED', receipt: { name: contract.name,
      before: prior, after, sourceSha256: contract.source_sha256, configSha256: contract.config_sha256,
      plannedVersion: 41, observedVersion: 42, adoptionSha256: B2_AI_HANDOFF_V42_ADOPTION_SHA256,
      evidenceSha256: adoption.evidenceSha256 } });
    assert.equal(reads, 2);
    assert.equal(readbacks, 1);
  }
});

test('B2 v42 adoption fails closed without the exact approved descriptor and original plan', async () => {
  const { adoption, plan, contract, prior, collateral, providerRow } = adoptedAiHandoffFixture();
  for (const candidate of [undefined, null, { ...adoption, observedVersion: 43 },
    { ...adoption, evidenceSha256: '0'.repeat(64) }, { ...adoption, providerPackageSha256: '0'.repeat(64) },
    { ...adoption, files: [] }]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, adoption: candidate,
      readRows: async () => [providerRow, collateral], readback: async () => assert.fail('unapproved adoption must stop') }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  const divergentPlan = explicitConnection.planB2FunctionStage({
    beforeRows: [{ ...prior, version: 39 }, collateral], contract,
  });
  await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan: divergentPlan, adoption,
    readRows: async () => assert.fail('wrong original plan must fail before provider reads'),
    readback: async () => assert.fail('wrong original plan must fail before package readback') }),
  { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  const wrongTarget = explicitConnection.planB2FunctionStage({
    beforeRows: [{ ...prior, slug: 'cleanup-stale-media-uploads' }, collateral],
    contract: { ...contract, name: 'cleanup-stale-media-uploads' },
  });
  await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan: wrongTarget, adoption,
    readRows: async () => assert.fail('adoption cannot authorize a different target'), readback: async () => assert.fail('different target') }),
  { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
});

test('B2 v42 adoption rejects any different live provider identity, metadata, or collateral', async () => {
  const { adoption, plan, prior, collateral, providerRow, proof } = adoptedAiHandoffFixture();
  for (const rows of [
    [prior, collateral], [{ ...providerRow, version: 41 }, collateral], [{ ...providerRow, version: 43 }, collateral],
    [{ ...providerRow, id: '01010101-0202-0303-0404-050505050505' }, collateral],
    [{ ...providerRow, updated_at: providerRow.updated_at - 1 }, collateral],
    [{ ...providerRow, updated_at: undefined }, collateral],
    [{ ...providerRow, ezbr_sha256: '0'.repeat(64) }, collateral],
    [{ ...providerRow, verify_jwt: true }, collateral],
    [{ ...providerRow, import_map: true }, collateral],
    [{ ...providerRow, entrypoint_path: 'other/index.ts' }, collateral],
    [{ ...providerRow, entrypoint_path: 'file://localhost' + adoption.entrypointPath }, collateral],
    [{ ...providerRow, entrypoint_path: 'FILE://' + adoption.entrypointPath }, collateral],
    [{ ...providerRow, entrypoint_path: 'file:/' + adoption.entrypointPath }, collateral],
    [{ ...providerRow, entrypoint_path: 'file://' + adoption.entrypointPath + '?version=42' }, collateral],
    [{ ...providerRow, entrypoint_path: 'file://' + adoption.entrypointPath + '#index.ts' }, collateral],
    [{ ...providerRow, entrypoint_path: 'file://' + adoption.entrypointPath.replace('/source/', '/source/../source/') }, collateral],
    [{ ...providerRow, entrypoint_path: 'file://' + adoption.entrypointPath.replace('/source/', '/source/%2e%2e/source/') }, collateral],
    [{ ...providerRow, entrypoint_path: adoption.entrypointPath.replace('/source/', '/source/./') }, collateral],
    [{ ...providerRow, source_sha256: '0'.repeat(64) }, collateral],
    [providerRow, { ...collateral, version: collateral.version + 1 }],
    [providerRow], [providerRow, collateral, collateral],
  ]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, adoption,
      readRows: async () => rows, readback: async () => assert.fail('divergent inventory must not reach readback') }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  for (const patch of [{ version: 41 }, { adoptionSha256: '0'.repeat(64) },
    { evidenceSha256: '0'.repeat(64) }, { sourceSha256: '0'.repeat(64) },
    { providerPackageSha256: '0'.repeat(64) }]) {
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, adoption,
      readRows: async () => [providerRow, collateral], readback: async () => ({ ...proof, ...patch }) }),
    { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
  for (const patch of [{ id: '01010101-0202-0303-0404-050505050505' },
    { updated_at: providerRow.updated_at + 1 }, { import_map: true },
    { entrypoint_path: 'other/index.ts' }, { entrypoint_path: 'file://localhost' + adoption.entrypointPath },
    { entrypoint_path: 'file://' + adoption.entrypointPath.replace('/source/', '/source/../source/') },
    { source_sha256: '0'.repeat(64) }]) {
    let reads = 0;
    await assert.rejects(explicitConnection.reconcileB2FunctionStage({ plan, adoption,
      readRows: async () => [reads++ === 0 ? providerRow : { ...providerRow, ...patch }, collateral],
      readback: async () => proof }), { code: 'B2_FUNCTION_DEPLOYMENT_FAILED' });
  }
});
