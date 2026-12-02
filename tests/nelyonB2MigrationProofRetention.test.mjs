import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as release from '../scripts/nelyon-production-release.mjs';
import {
  b2FunctionManifestSha256,
  canonicalB2FunctionDeploymentProof,
  createB2FunctionDeploymentAttempt,
} from '../scripts/nelyon-b2-function-deployment-proof.mjs';
const receipt={schemaVersion:1,authorityId:'web-control-centers-b2-release-authority-v1',verified:true,...Object.fromEntries(['descriptorSha256','publicContractSha256','privateAuthoritySha256','bindingSha256','successorCatalogSha256','securityAdvisorSha256','backupSha256','approvalSha256'].map(k=>[k,'a'.repeat(64)]))};
function fixture(t,{releaseId='nelyon-20261118-001'}={}){
 const parent=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(parent,'b2-proof-retain-')),source=path.join(root,'source'),destinationDirectory=path.join(root,'gate');fs.mkdirSync(source);fs.mkdirSync(destinationDirectory);
 t.after(()=>{assert.equal(path.dirname(fs.realpathSync(root)),parent);fs.rmSync(root,{recursive:true,force:false});});
 const request={runId:'123456789',runAttempt:1,releaseId,approvedSha:'b'.repeat(40)};
 const functionNames=['ai-handoff','cleanup-stale-media-uploads','content-safety-scan','create-media-upload','finalize-media-upload','get-media-url','process-scheduled-publications','video-semantic-index'];
 const functionManifest=functionNames.map((name,index)=>({name,verify_jwt:index>=2&&index!==6,source_sha256:release.sha256Hex(`source:${name}`),config_sha256:release.sha256Hex(`config:${name}`)}));
 const beforeRows=functionManifest.filter(item=>item.name!=='process-scheduled-publications').map((item,index)=>({name:item.name,status:'ACTIVE',verify_jwt:item.verify_jwt,version:index+1,ezbr_sha256:release.sha256Hex(`before:${item.name}`)}));
 const manifest={identity:{run_id:request.runId,run_attempt:1,release_id:request.releaseId,approved_sha:request.approvedSha},resources:{web_control_centers_b2_transition:{descriptorSha256:receipt.descriptorSha256,expectedPrivateAuthoritySha256:receipt.privateAuthoritySha256,publicContractSha256:receipt.publicContractSha256,contract:{functions:functionManifest}}}};
 const proof={runId:request.runId,runAttempt:1,releaseId:request.releaseId,approvedSha:request.approvedSha,manifestSha256:release.sha256Hex(release.canonicalJson(manifest)),stage:'migrations',verifiedAt:'2026-11-18T12:00:00.000Z',receipt};
 const deploymentProof=createB2FunctionDeploymentAttempt({manifest:functionManifest,manifestSha256:b2FunctionManifestSha256(functionManifest),beforeRows,capturedAt:'2026-11-18T12:00:30.000Z'});
 const diagnostic={schemaVersion:1,result:'B2_MIGRATION_CONNECTION_FAILED',runId:request.runId,
  runAttempt:request.runAttempt,releaseId:request.releaseId,approvedSha:request.approvedSha,
  manifestSha256:release.sha256Hex(release.canonicalJson(manifest)),stage:'migrations',connectionPhase:'dry-run',
  diagnostic:{phase:'B2_EXPLICIT_CONNECTION',boundary:'READINESS',kind:'TIMEOUT',attempt:1,
   elapsedMs:12000,exitCode:null,stdoutBytes:0,stderrBytes:0}};
 const options={trustedProofRoot:source,destinationDirectory,manifest,request,expectedReceipt:receipt};return {options,proof,functionProof:{...proof,stage:'functions',verifiedAt:'2026-11-18T12:01:00.000Z'},deploymentProof,diagnostic,source:path.join(source,'protected-stage-proofs.json'),destination:path.join(destinationDirectory,'protected-stage-proofs.json'),functionSource:path.join(source,'function-deployment-proof.json'),functionDestination:path.join(destinationDirectory,'function-deployment-proof.json'),diagnosticSource:path.join(source,'migration-connection-diagnostic.json'),diagnosticDestination:path.join(destinationDirectory,'migration-connection-diagnostic.json')};
}
test('absent migration attempt proof is not invented',t=>{const f=fixture(t);assert.equal(release.retainB2MigrationAttemptProof(f.options),false);assert.equal(fs.existsSync(f.destination),false);});
test('public attempt proof survives a failed operation without claiming successful deployment',t=>{const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof]));assert.equal(release.retainB2MigrationAttemptProof(f.options),true);assert.deepEqual(JSON.parse(fs.readFileSync(f.destination)),[f.proof]);assert.equal(release.retainB2MigrationAttemptProof(f.options),true);assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(f.destination))).includes('complete'),false);});
test('public attempt proof accepts the canonical production release ID',t=>{const f=fixture(t,{releaseId:'b2-release-3bc0149-20261125T0647Z'});fs.writeFileSync(f.source,release.canonicalJson([f.proof]));assert.equal(release.retainB2MigrationAttemptProof(f.options),true);assert.deepEqual(JSON.parse(fs.readFileSync(f.destination)),[f.proof]);assert.equal(release.retainB2MigrationAttemptProof(f.options),true);});
test('public attempt proof rejects release IDs outside the canonical contract',t=>{for(const releaseId of ['short','bad id','bad/id','a'.repeat(129)]){const f=fixture(t,{releaseId});fs.writeFileSync(f.source,release.canonicalJson([f.proof]));assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));assert.equal(fs.existsSync(f.destination),false);}});
test('public attempt proof retains the exact migration/functions prefix after Edge mutation starts',t=>{const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof,f.functionProof]));fs.writeFileSync(f.functionSource,canonicalB2FunctionDeploymentProof(f.deploymentProof));assert.equal(release.retainB2MigrationAttemptProof(f.options),true);assert.deepEqual(JSON.parse(fs.readFileSync(f.destination)),[f.proof,f.functionProof]);assert.deepEqual(JSON.parse(fs.readFileSync(f.functionDestination)),f.deploymentProof);assert.equal(JSON.stringify(JSON.parse(fs.readFileSync(f.destination))).includes('complete'),false);});
test('function deployment proof is accepted only at its canonical trusted path with canonical bytes',t=>{for(const variant of ['wrong-path','non-canonical']){const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof,f.functionProof]));const bytes=canonicalB2FunctionDeploymentProof(f.deploymentProof);if(variant==='wrong-path')fs.writeFileSync(`${f.functionSource}.other`,bytes);else fs.writeFileSync(f.functionSource,`${bytes} `);assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));assert.equal(fs.existsSync(f.destination),false);assert.equal(fs.existsSync(f.functionDestination),false);}});
test('function proof cannot appear alone, first, duplicated or with a different receipt',t=>{for(const proofs of [f=>[f.functionProof],f=>[f.functionProof,f.proof],f=>[f.proof,f.functionProof,f.functionProof],f=>[f.proof,{...f.functionProof,receipt:{...receipt,approvalSha256:'0'.repeat(64)}}]]){const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson(proofs(f)));assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));assert.equal(fs.existsSync(f.destination),false);}});
test('unknown fields, secret marker, wrong identity and mismatched receipt never leave staging',t=>{for(const variant of [{extra:'PRIVATE_SECRET_MARKER'},{runId:'999'},{stage:'functions'},{receipt:{...receipt,extra:'PRIVATE_SECRET_MARKER'}},{receipt:{...receipt,approvalSha256:'0'.repeat(64)}}]){const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([{...f.proof,...variant}]));assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));assert.equal(fs.existsSync(f.destination),false);}});
test('sanitized migration connection diagnostic is retained with the exact failed-attempt identity',t=>{
 const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof]));
 fs.writeFileSync(f.diagnosticSource,release.canonicalJson(f.diagnostic));
 assert.equal(release.retainB2MigrationAttemptProof(f.options),true);
 assert.deepEqual(JSON.parse(fs.readFileSync(f.diagnosticDestination)),f.diagnostic);
 assert.deepEqual(JSON.parse(fs.readFileSync(f.destination)),[f.proof]);
 assert.equal(release.retainB2MigrationAttemptProof(f.options),true);
});
test('migration connection diagnostic writer publishes one canonical secret-free file without overwrite',t=>{
 const f=fixture(t);
 assert.equal(typeof release.writeB2MigrationConnectionDiagnostic,'function');
 assert.equal(release.writeB2MigrationConnectionDiagnostic({trustedProofRoot:path.dirname(f.diagnosticSource),
  evidence:f.diagnostic}),true);
 assert.deepEqual(JSON.parse(fs.readFileSync(f.diagnosticSource)),f.diagnostic);
 assert.doesNotMatch(fs.readFileSync(f.diagnosticSource,'utf8'),/password|token|authorization|PRIVATE_SECRET_MARKER/iu);
 assert.throws(()=>release.writeB2MigrationConnectionDiagnostic({trustedProofRoot:path.dirname(f.diagnosticSource),
  evidence:f.diagnostic}));
});
test('migration connection diagnostic rejects unknown fields, secret text and identity drift',t=>{
 for(const mutate of [
  value=>({...value,extra:'PRIVATE_SECRET_MARKER'}),
  value=>({...value,approvedSha:'0'.repeat(40)}),
  value=>({...value,diagnostic:{...value.diagnostic,providerMessage:'PRIVATE_SECRET_MARKER'}}),
 ]){
  const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof]));
  fs.writeFileSync(f.diagnosticSource,release.canonicalJson(mutate(f.diagnostic)));
  assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));
  assert.equal(fs.existsSync(f.destination),false);assert.equal(fs.existsSync(f.diagnosticDestination),false);
 }
});
test('migration connection diagnostic rejects impossible optional-field combinations',t=>{
 const f=fixture(t);const base=f.diagnostic;
 for(const diagnostic of [
  {...base.diagnostic,httpStatus:403},
  {...base.diagnostic,kind:'HTTP_REJECTED'},
  {...base.diagnostic,boundary:'APPLY',kind:'EXIT_NONZERO',readinessFailureClass:'CONNECTION_REFUSED'},
  {...base.diagnostic,terminalBudgetExhausted:true},
  {...base.diagnostic,reconciliation:{attempted:0,succeeded:0,failed:0,skippedBudget:0,lastOutcome:'SUCCESS',lastHttpStatus:200,lastElapsedMs:0}},
 ])assert.throws(()=>release.canonicalB2MigrationConnectionDiagnostic({...base,diagnostic}));
});
test('migration connection diagnostic cannot be added after the retained proof completion marker',t=>{
 const f=fixture(t);fs.writeFileSync(f.source,release.canonicalJson([f.proof]));
 assert.equal(release.retainB2MigrationAttemptProof(f.options),true);
 fs.writeFileSync(f.diagnosticSource,release.canonicalJson(f.diagnostic));
 assert.throws(()=>release.retainB2MigrationAttemptProof(f.options));
 assert.equal(fs.existsSync(f.diagnosticDestination),false);
});
