import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { privateRuntimeClosureMemberPaths } from '../scripts/nelyon-private-runtime-closure.mjs';

const workflow = readFileSync(new URL('../.github/workflows/nelyon-production-release.yml', import.meta.url), 'utf8')
  .replace(/\r\n?/gu, '\n');

function job(name, next) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  const end = next ? workflow.indexOf(`\n  ${next}:\n`, start + 1) : workflow.length;
  assert.notEqual(start, -1, `${name} job missing`);
  assert.ok(end > start, `${name} job boundary missing`);
  return workflow.slice(start, end);
}

function bootstrapMembers(source, plane) {
  const begin = source.indexOf(`// NELYON_AUTHORITY_${plane}_RUNTIME_BOOTSTRAP_BEGIN`);
  const end = source.indexOf(`// NELYON_AUTHORITY_${plane}_RUNTIME_BOOTSTRAP_END`, begin + 1);
  assert.ok(begin >= 0 && end > begin, `${plane} runtime bootstrap markers missing`);
  const bootstrap = source.slice(begin, end);
  const match = bootstrap.match(/const members = Object\.freeze\(\[([\s\S]*?)\n\s*\]\);/u);
  assert.ok(match, 'observer runtime member list missing');
  return match[1].trim().split(/\r?\n/u).map(line => {
    const item = line.match(/^\s*'([^']+)',\s*$/u);
    assert.ok(item, `unexpected observer runtime member syntax: ${line}`);
    return item[1];
  });
}

test('main base check covers PRs regardless of changed paths and has no production capability', () => {
  const baseCheck = readFileSync(new URL('../.github/workflows/nelyon-main-base-verification.yml', import.meta.url), 'utf8')
    .replace(/\r\n?/gu, '\n');
  assert.match(baseCheck, /^on:\n  pull_request:\n    branches:\n      - main\n    types:/mu);
  assert.match(baseCheck, /\n      - (?:opened|synchronize|reopened|ready_for_review|edited)\n/u);
  assert.match(baseCheck, /^permissions:\n  contents: read\n\njobs:/mu);
  assert.match(baseCheck, /\n    name: nelyon-main-base-proof\n/u);
  const verifyLiveBase = 'gh api "repos/$GITHUB_REPOSITORY/branches/main" --jq .commit.sha';
  const verifyAncestry = 'gh api "repos/$GITHUB_REPOSITORY/compare/$BASE_SHA...$HEAD_SHA?per_page=1"';
  const beforeCompare = baseCheck.indexOf(verifyLiveBase);
  const compare = baseCheck.indexOf(verifyAncestry);
  const afterCompare = baseCheck.lastIndexOf(verifyLiveBase);
  assert.ok(beforeCompare > 0 && beforeCompare < compare && compare < afterCompare,
    'the check must read live main before and after comparison, because the PR event can report a stale base');
  assert.equal((baseCheck.match(/"\$current_base" == "\$BASE_SHA"/gu) ?? []).length, 2);
  assert.match(baseCheck, /gh api "repos\/\$GITHUB_REPOSITORY\/compare\/\$BASE_SHA\.\.\.\$HEAD_SHA\?per_page=1"/u);
  assert.match(baseCheck, /--jq '\.merge_base_commit\.sha' \| grep --fixed-strings --line-regexp -- "\$BASE_SHA"/u);
  assert.doesNotMatch(baseCheck, /paths(?:-ignore)?:|pull_request_target:|workflow_dispatch:|\n\s+(?:if|uses|environment):|secrets\.|:\s*write\b/u);
});

test('authority observation is a separate terminal workflow mode and skips the normal plan plane', () => {
  assert.match(workflow, /\n\s+- authority_observe\n/u);
  assert.match(workflow, /run-name:.*authority_observe/u);
  const plan = job('plan', 'private-authority-check');
  assert.match(plan, /inputs\.mode != 'authority_observe'[\s\S]*inputs\.mode != 'authority_issue'/u);
  const observer = job('authority-observation', 'authority-issue');
  assert.match(observer, /if:\s*\$\{\{ inputs\.mode == 'authority_observe' \}\}/u);
  assert.doesNotMatch(observer, /needs:\s*\[?plan/u);
});

test('V2 material preparation is a terminal read-only path in the canonical release workflow', () => {
  assert.match(workflow, /\n\s+- release_v2_material\n/u);
  const material = job('release-v2-material', 'release-v2-owner-review');
  assert.match(material, /if:\s*\$\{\{ inputs\.mode == 'release_v2_material'/u);
  assert.match(material, /prepareProtectedB2ReleaseMaterial/u);
  assert.match(material, /webArtifactSha256: process\.env\.INPUT_CREATOR_WEB_ARTIFACT_SHA256/u);
  assert.match(material, /verifyCreatorStudioWebBuild\(\{ material, repositoryRoot, environment \}\)/u);
  assert.match(material, /VITE_SUPABASE_PUBLISHABLE_KEY: \$\{\{ vars\.VITE_SUPABASE_PUBLISHABLE_KEY \}\}/u);
  assert.match(material, /GITHUB_SHA/u);
  assert.match(material, /persist-credentials:\s*false/u);
  assert.match(material, /node-version:\s*'24\.21\.0'/u);
  assert.match(material, /name:\s*nelyon-b2-release-material-/u);
  assert.doesNotMatch(material, /environment:|secrets\.|actions:\s*write|deployments:\s*write|\bauthority-issue\b/u);
  const plan = job('plan', 'private-authority-check');
  assert.match(plan, /inputs\.mode != 'release_v2_material'/u);
});

test('V2 owner review uses a dedicated environment and cannot enter the production plan plane', () => {
  const review = job('release-v2-owner-review', 'r2-runtime-access-probe');
  assert.match(review, /environment:\s*nelyon-release-owner-consent/u);
  assert.match(review, /name:\s*Record persistent B2 owner consent/u);
  assert.match(review, /inputs\.mode == 'release_v2_approve'/u);
  assert.match(review, /inputs\.mode == 'release_v2_revoke'/u);
  assert.match(review, /needs:\s*release-v2-material/u);
  assert.match(review, /github\.actor_id == vars\.NELYON_RELEASE_DISPATCHER_ID/u);
  assert.doesNotMatch(review, /secrets\.|:\s*write\b|env:\s*production/u);
  const plan = job('plan', 'private-authority-check');
  for (const mode of ['release_v2_approve', 'release_v2_revoke']) {
    assert.ok(plan.includes(`inputs.mode != '${mode}'`), `${mode} must skip production`);
  }
});

test('V2 registration authenticates an already completed review and cannot enter deployment', () => {
  const registrar = job('release-v2-consent', 'release-v2-material');
  assert.match(registrar, /inputs\.mode == 'release_v2_record'/u);
  assert.match(registrar, /environment:\s*production/u);
  assert.match(registrar, /actions:\s*read/u);
  assert.match(registrar, /Authenticate and record completed B2 review/u);
  assert.match(registrar, /authenticatePersistentOwnerDecision/u);
  assert.match(registrar, /dispatcherId:\s*env\.NELYON_RELEASE_DISPATCHER_ID/u);
  assert.match(registrar, /createProtectedB2JournalStore/u);
  assert.match(registrar, /prepareProtectedB2ReleaseMaterial/u);
  assert.match(registrar, /webArtifactSha256: (?:process\.)?env\.INPUT_CREATOR_WEB_ARTIFACT_SHA256/u);
  const planBoundary = registrar.indexOf('- name: Verify exact B2 migration plan with persistent consent');
  assert.ok(planBoundary > 0);
  const steps = registrar.split('\n      - name: ');
  const journalStepNames = [
    'Initialize only the protected B2 journal genesis',
    'Authenticate and record completed B2 review',
    'Verify exact B2 migration plan with persistent consent',
  ];
  const [initialize, record, deployment] = journalStepNames.map(name => steps.find(step => step.startsWith(name + '\n')));
  const build = steps.find(step => step.startsWith('Verify the reviewed Creator Studio build with public configuration only\n'));
  assert.ok(build && steps.indexOf(build) < steps.indexOf(deployment));
  assert.doesNotMatch(build, /secrets\.|CLOUDFLARE_API_TOKEN|SUPABASE_ACCESS_TOKEN/u);
  assert.match(build, /inputs\.mode != 'release_v2_record'/u);
  assert.match(deployment, /\['release_v2_web', executeProtectedB2PersistentWeb\]/u);
  assert.match(deployment, /CLOUDFLARE_API_TOKEN: .*inputs\.creator_web_artifact_sha256 != '' .*inputs\.mode != 'release_v2_plan' .*inputs\.mode != 'release_v2_gate'/u);
  assert.match(registrar, /\[\[ "\$INPUT_CREATOR_WEB_ARTIFACT_SHA256" =~ \^\[0-9a-f\]\{64\}\$ && "\$INPUT_MODE" != release_v2_journal_initialize/u);
  assert.match(registrar, /elif \[\[ "\$INPUT_MODE" == release_v2_web \]\]; then\s+exit 2/u);
  assert.doesNotMatch(record, /CLOUDFLARE_API_TOKEN|executeProtectedB2PersistentWeb/u);
  assert.match(job('plan', 'private-authority-check'), /inputs\.mode != 'release_v2_web'/u);
  assert.ok(initialize && record);
  assert.match(initialize, /if:.*inputs\.mode == 'release_v2_journal_initialize' \}\}/u);
  assert.match(initialize, /initializeProtectedB2JournalGenesis\(\{ environment: process\.env \}\)/u);
  assert.doesNotMatch(initialize, /SUPABASE_|NELYON_RELEASE_OWNER_EVIDENCE_SIGNER|control\.record|executeProtectedB2Persistent|createProtectedB2JournalStore/u);
  assert.match(record, /if:.*inputs\.mode == 'release_v2_record' \}\}/u);
  assert.match(record, /RELEASE_V2_RECORD_RUNTIME_CORRECTION/u);
  assert.match(record, /prepareProtectedB2RuntimeCorrection/u);
  assert.match(record, /control\.readApprovalReference\(oldInput\)/u);
  assert.match(record, /control\.recordRuntimeCorrection\(originalApproval, attested, evidence\)/u);
  assert.match(record, /control\.readRuntimeCorrectionReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeSuccessor\(originalApproval, firstApproval, attested, evidence\)/u);
  assert.match(record, /control\.readRuntimeSuccessorReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeReadbackSuccessor\(originalApproval, firstApproval, secondApproval, attested, evidence,\s*corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /control\.readRuntimeReadbackSuccessorReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeReadbackRepair\(originalApproval, firstApproval, secondApproval, thirdApproval, attested, evidence,\s*corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /control\.readRuntimeReadbackRepairReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeArchiveTransportRepair\(originalApproval, firstApproval, secondApproval, thirdApproval, fourthApproval, attested, evidence,\s*corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /control\.readRuntimeArchiveTransportRepairReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeArchiveEncodingRepair\(originalApproval, firstApproval, secondApproval,\s*thirdApproval, fourthApproval, fifthApproval, attested, evidence, corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /control\.readRuntimeArchiveEncodingRepairReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimeProviderArchiveProof\(originalApproval, firstApproval, secondApproval,\s*thirdApproval, fourthApproval, fifthApproval, sixthApproval, attested, evidence, corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /control\.readRuntimeProviderArchiveProofReference\(originalApproval\)/u);
  assert.match(record, /control\.recordRuntimePostcheckRpcRepair\(originalApproval, firstApproval, secondApproval,\s*thirdApproval, fourthApproval, fifthApproval, sixthApproval, seventhApproval, attested, evidence,\s*corrected\.functionAdoptionSha256\)/u);
  assert.match(record, /seventh\.materialSha256 !== seventhMaterial\.sha256/u);
  assert.match(record, /sixth\.materialSha256 !== sixthMaterial\.sha256/u);
  assert.match(record, /fifth\.materialSha256 !== fifthMaterial\.sha256/u);
  assert.match(record, /fourth\.materialSha256 !== fourthMaterial\.sha256/u);
  assert.match(record, /third\.materialSha256 !== thirdMaterial\.sha256/u);
  assert.match(record, /second\.materialSha256 !== secondMaterial\.sha256/u);
  assert.match(record, /prior\.materialSha256 !== firstMaterial\.sha256/u);
  assert.match(record, /authenticateArchivedB2PersistentOwnerDecision/u);
  assert.doesNotMatch(record, /initializeProtectedB2JournalGenesis|executeProtectedB2Persistent|SUPABASE_ACCESS_TOKEN/u);
  assert.doesNotMatch(registrar.slice(0, planBoundary), /SUPABASE_ACCESS_TOKEN/u);
  assert.match(record, /NELYON_RELEASE_OWNER_EVIDENCE_SIGNER:.*secrets\.NELYON_RELEASE_OWNER_EVIDENCE_SIGNER/u);
  assert.match(record, /signB2PersistentOwnerDecision\(review, env\.NELYON_RELEASE_OWNER_EVIDENCE_SIGNER\)/u);
  assert.match(record, /control\.record\(attested, evidence\)/u);
  assert.doesNotMatch(registrar, /deployments:\s*write|id-token:\s*write|cancel-in-progress:\s*true/u);
  assert.match(registrar, /group:.*release_v2_record.*nelyon-owner-decision.*\|\| 'nelyon-supabase-production'/u);
  assert.match(registrar, /queue:\s*max/u);
  for (const group of workflow.matchAll(/group: nelyon-supabase-production\n([^\n]+)/gu)) {
    assert.match(group[1], /queue:\s*max/u);
  }
  const controlledPlan = registrar.slice(planBoundary);
  assert.match(controlledPlan, /NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY:.*vars\.NELYON_RELEASE_OWNER_EVIDENCE_PUBLIC_KEY/u);
  assert.doesNotMatch(controlledPlan, /NELYON_RELEASE_OWNER_EVIDENCE_SIGNER/u);
  assert.match(controlledPlan, /inputs\.mode == 'release_v2_plan'/u);
  assert.match(controlledPlan, /executeProtectedB2PersistentPlan/u);
  assert.match(controlledPlan, /NELYON_RELEASE_DISPATCHER_ID/u);
  assert.doesNotMatch(controlledPlan, /db push|functions deploy|authority-issue|release_v2_record|release_v2_journal_initialize/u);
  assert.ok(registrar.indexOf('Verify exact protected runtime') < registrar.indexOf('NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY:'));
  assert.ok(registrar.indexOf('Verify exact protected runtime') < registrar.indexOf('NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN:'));
  for (const [binding, source] of [
    ['NELYON_RELEASE_JOURNAL_GENESIS_SHA256', 'vars'],
    ['NELYON_RELEASE_JOURNAL_LOCK_READ_TOKEN', 'secrets'],
  ]) {
    const assignment = new RegExp(`^[ \t]+${binding}: (.*)$`, 'gmu');
    const scopedBindings = steps.flatMap(step => [...step.matchAll(assignment)].map(([, value]) =>
      [step.split('\n', 1)[0], value]));
    assert.deepEqual(scopedBindings, journalStepNames.map(name => [name, `\${{ ${source}.${binding} }}`]), binding);
  }
  assert.doesNotMatch(registrar, /createR2B2ReleaseJournalStore/u);
  const plan = job('plan', 'private-authority-check');
  assert.match(plan, /inputs\.mode != 'release_v2_record'/u);
  assert.match(plan, /inputs\.mode != 'release_v2_journal_initialize'/u);
  assert.match(plan, /inputs\.mode != 'release_v2_plan'/u);
  assert.match(plan, /inputs\.mode != 'release_v2_gate'/u);
  assert.match(controlledPlan, /executeProtectedB2PersistentGate/u);
  assert.match(workflow, /\n\s+- release_v2_authority\n/u);
  assert.match(controlledPlan, /inputs\.mode == 'release_v2_authority'/u);
  assert.match(controlledPlan, /executeProtectedB2PersistentAuthority/u);
  assert.match(controlledPlan, /NELYON_B2_DOCKER_BIN: \/usr\/bin\/docker/u);
  assert.match(plan, /inputs\.mode != 'release_v2_authority'/u);
  for (const [mode, executor] of [['migrations', 'executeProtectedB2PersistentMigrations'],
    ['functions', 'executeProtectedB2PersistentFunctions']]) {
    assert.ok(registrar.includes(`['release_v2_${mode}', ${executor}]`));
    assert.ok(plan.includes(`inputs.mode != 'release_v2_${mode}'`));
  }
  assert.match(registrar, /supabase\/setup-cli@[a-f0-9]{40}\n\s*with:\n\s*version: '2\.120\.0'/u);
  assert.match(controlledPlan, /NELYON_SUPABASE_CLI_SHA256:.*vars\.NELYON_SUPABASE_CLI_SHA256/u);
});

test('V2 closure modes use the protected dispatcher, journal and exact checkout', () => {
  const closure = job('release-v2-consent', 'release-v2-material');
  const plan = job('plan', 'private-authority-check');
  for (const [mode, stage] of [['postcheck', 'Postcheck'], ['baseline', 'Baseline'], ['final_plan', 'FinalPlan']]) {
    const name = `release_v2_${mode}`;
    assert.ok(workflow.includes(`- ${name}\n`));
    assert.ok(closure.includes(`['${name}', executeProtectedB2Persistent${stage}]`));
    assert.ok(plan.includes(`inputs.mode != '${name}'`));
  }
  assert.match(closure, /github\.actor_id == vars\.NELYON_RELEASE_DISPATCHER_ID/u);
  assert.match(closure, /environment:\s*production/u);
  assert.match(closure, /git show -s --format=%P "\$GITHUB_SHA"/u);
  assert.match(closure, /is_runtime_candidate\(\) \{/u);
  assert.match(closure, /"\$predecessor" == 609012d130fbe5919eb56bf66750f1cbff97cfeb\s*\\\s*&& "\$ancestor" == c43ff57cc2bf4721e362acc2aebe88e8f22cd4f7/u);
  assert.match(closure, /release_v2_migrations\|release_v2_functions\)\s*\[\[ "\$parent" != 609012d130fbe5919eb56bf66750f1cbff97cfeb \]\]\s*\[\[ "\$parent" != 7e8ab28aed1f619f3791f3a9aa3b18efed5859e2 \]\]/u);
  assert.match(closure, /release_v2_postcheck\)\s*\[\[ "\$parent" != 7e8ab28aed1f619f3791f3a9aa3b18efed5859e2 \]\]/u);
  assert.match(closure, /"\$predecessor" == 7e8ab28aed1f619f3791f3a9aa3b18efed5859e2\s*\\\s*&& "\$ancestor" == 609012d130fbe5919eb56bf66750f1cbff97cfeb/u);
  assert.match(closure, /control\.readRuntimePostcheckRpcRepairReference\(originalApproval\)/u);
  assert.match(closure, /control\.recordRuntimeBaselineProviderRepair\(originalApproval, firstApproval, secondApproval,\s*thirdApproval, fourthApproval, fifthApproval, sixthApproval, seventhApproval, eighthApproval, attested,\s*evidence, corrected\.functionAdoptionSha256\)/u);
  assert.match(closure, /"\$predecessor" == c43ff57cc2bf4721e362acc2aebe88e8f22cd4f7\s*\\\s*&& "\$ancestor" == bb4058d0188f7f114ca2633791018ebb3f5ab1b7/u);
  assert.match(closure, /"\$predecessor" == bb4058d0188f7f114ca2633791018ebb3f5ab1b7\s*\\\s*&& "\$ancestor" == a4e72ebc64acb73f9eb8d8e895cf8bef4ab3183c/u);
  assert.match(closure, /predecessor="\$\(git show -s --format=%P "\$candidate"\)"/u);
  assert.match(closure, /"\$predecessor" == "\$INPUT_APPROVED_SHA" \]\] && return 0/u);
  assert.match(closure, /ancestor="\$\(git show -s --format=%P "\$predecessor"\)"/u);
  assert.match(closure, /"\$ancestor" == "\$INPUT_APPROVED_SHA" \|\| "\$\(git show -s --format=%P "\$ancestor"\)" == "\$INPUT_APPROVED_SHA"/u);
  assert.match(closure, /"\$INPUT_CONFIRMATION" == RELEASE_V2_RECORD_RUNTIME_CORRECTION \]\]\s+is_runtime_candidate "\$GITHUB_SHA"/u);
  assert.match(closure, /"\$parent" == "\$INPUT_APPROVED_SHA" \]\] \|\| is_runtime_candidate "\$parent"/u);
  assert.match(closure, /"\$INPUT_MODE" == release_v2_baseline \]\]\s+is_runtime_candidate "\$GITHUB_SHA"/u);
  assert.match(closure, /release_v2_web\)\s*\[\[ -n "\$INPUT_CREATOR_WEB_ARTIFACT_SHA256" \]\]\s*\[\[ "\$parent" == "\$INPUT_APPROVED_SHA" \]\] \|\| is_runtime_candidate "\$GITHUB_SHA"/u);
  assert.ok(closure.indexOf('observer.verifyCreatorWebUploadFailure') > 0);
  assert.ok(closure.indexOf('observer.verifyCreatorWebUploadFailure') < closure.indexOf('control.recordRuntimeSuccessor('));
  assert.match(closure, /release_v2_migrations\|release_v2_functions\)/u);
  assert.match(closure, /release_v2_postcheck\)/u);
  assert.match(closure, /git diff --name-only "\$parent" "\$GITHUB_SHA"\)" == \.github\/nelyon-production-release-policy\.json/u);
  assert.match(closure, /release_v2_migrations\|release_v2_functions\) export NELYON_SUPABASE_CLI_SHIM/u);
  assert.match(closure, /if: .*release_v2_baseline.*steps\.release-v2-stage\.outputs\.baseline_proposal/u);
  assert.doesNotMatch(closure, /(?:contents|pull-requests):\s*write|\b(?:git push|gh pr merge)\b/u);
});

test('authority issuance is an isolated terminal owner-dispatch path with protected concurrency and no deployment plane', () => {
  assert.match(workflow, /\n\s+- authority_issue\n/u);
  assert.match(workflow, /run-name:.*authority_issue.*inputs\.release_id/u);
  const issuer = job('authority-issue', 'plan');
  assert.match(issuer, /name:\s*Issue immutable B2 private authority/u);
  assert.match(issuer, /if:\s*\$\{\{ inputs\.mode == 'authority_issue' \}\}/u);
  assert.match(issuer, /environment:\s*production/u);
  assert.match(issuer, /group:\s*nelyon-supabase-production/u);
  assert.match(issuer, /cancel-in-progress:\s*false/u);
  assert.match(issuer, /contents:\s*read/u);
  assert.match(issuer, /actions:\s*read/u);
  assert.doesNotMatch(issuer, /contents:\s*write|deployments:\s*write|id-token:\s*write/u);
  assert.doesNotMatch(issuer, /supabase\s+(?:db push|migration|functions deploy)|wrangler\s+(?:deploy|versions?)|eas update/u);
  assert.doesNotMatch(issuer, /needs:\s*\[?plan/u);
});

test('authority issuer verifies closure before scoped credentials and retains only one-day sanitized release metadata', () => {
  const issuer = job('authority-issue', 'plan');
  const closureStart = issuer.indexOf('- name: Verify protected private runtime closure before issuance');
  const installStart = issuer.indexOf('- name: Install exact private runtime dependency without scripts before issuance');
  const issueStart = issuer.indexOf('- name: Issue exact immutable B2 private authority');
  assert.ok(closureStart > 0 && installStart > closureStart && issueStart > installStart);
  const closure = issuer.slice(closureStart, installStart);
  assert.match(closure, /NELYON_AUTHORITY_ISSUE_RUNTIME_BOOTSTRAP_BEGIN/u);
  assert.match(closure, /scripts\/nelyon-private-authority-issuer\.mjs/u);
  assert.deepEqual(bootstrapMembers(closure, 'ISSUE'), privateRuntimeClosureMemberPaths());
  assert.doesNotMatch(closure, /GITHUB_TOKEN|R2_ACCESS_KEY|R2_SECRET_ACCESS/u);
  const installation = issuer.slice(installStart, issueStart);
  assert.match(installation, /run:\s*npm ci --ignore-scripts/u);
  assert.doesNotMatch(installation, /npm install|SUPABASE_ACCESS_TOKEN|GITHUB_TOKEN|R2_ACCESS_KEY|R2_SECRET_ACCESS/u);
  const credentialScope = issuer.slice(issueStart);
  for (const name of ['GITHUB_TOKEN', 'NELYON_PRIVATE_AUTHORITY_R2_ACCESS_KEY_ID',
    'NELYON_PRIVATE_AUTHORITY_R2_SECRET_ACCESS_KEY']) assert.match(credentialScope, new RegExp(`${name}:`, 'u'));
  assert.match(credentialScope, /authority-issue[\s\S]*--observation-run[\s\S]*--observation-sha256[\s\S]*--release-id/u);
  assert.match(issuer, /INPUT_AUTHORITY_INTEGRATION_BASE_SHA[\s\S]*109395035d13ba3db8d338dc3b2524191defe873/u);
  assert.match(credentialScope, /NELYON_B2_DOCKER_BIN:\s*\/usr\/bin\/docker/u);
  assert.match(credentialScope, /realpathSync\(docker\) !== docker[\s\S]*stat\.uid !== 0[\s\S]*stat\.mode & 0o022/u);
  assert.match(issuer, /name:\s*nelyon-b2-authority-issuance-\$\{\{ github\.run_id \}\}/u);
  assert.match(issuer, /--approved-descriptor-output "\$RUNNER_TEMP\/nelyon-b2-authority-issue\/nelyon-web-control-centers-b2-release-descriptor\.json"/u);
  const uploadStart = issuer.indexOf('- name: Upload sanitized authority issuance metadata');
  const cleanupStart = issuer.indexOf('- name: Clean authority issuance scratch');
  const upload = issuer.slice(uploadStart, cleanupStart);
  assert.ok(uploadStart >= 0 && cleanupStart > uploadStart);
  const uploadPaths = [...upload.matchAll(/^\s{12}(\$\{\{ runner\.temp \}\}\/nelyon-b2-authority-issue\/[^\r\n]+)$/gmu)]
    .map(match => match[1]);
  assert.deepEqual(uploadPaths, [
    '${{ runner.temp }}/nelyon-b2-authority-issue/receipt.json',
    '${{ runner.temp }}/nelyon-b2-authority-issue/nelyon-web-control-centers-b2-release-descriptor.json',
  ]);
  assert.match(issuer, /if-no-files-found:\s*error/u);
  assert.match(issuer, /retention-days:\s*1/u);
  assert.match(issuer, /rm -rf "\$RUNNER_TEMP\/nelyon-b2-authority-issue"/u);
  const cleanup = issuer.slice(cleanupStart, issuer.indexOf('- name: Require complete immutable authority issuance'));
  assert.match(cleanup, /if:\s*\$\{\{ always\(\) \}\}/u);
});

test('authority observation has the protected read-only environment and one scoped Supabase token', () => {
  const observer = job('authority-observation', 'authority-issue');
  assert.match(observer, /environment:\s*production/u);
  assert.match(observer, /group:\s*nelyon-supabase-production/u);
  assert.match(observer, /cancel-in-progress:\s*false/u);
  assert.match(observer, /contents:\s*read/u);
  assert.doesNotMatch(observer, /(?:actions|deployments|id-token|packages|pull-requests|statuses):/u);
  assert.doesNotMatch(observer, /contents:\s*write/u);
  assert.equal((observer.match(/SUPABASE_ACCESS_TOKEN:\s*\$\{\{ secrets\.SUPABASE_ACCESS_TOKEN \}\}/gu) ?? []).length, 1);
  for (const forbidden of [
    'CLOUDFLARE_', 'R2_', 'AWS_', 'SUPABASE_DB_PASSWORD', 'SUPABASE_SERVICE_ROLE',
    'NELYON_PRIVATE_AUTHORITY_R2_', 'NELYON_PRIVATE_AUTHORITY_RECEIPT',
    'NELYON_PRIVATE_AUTHORITY_SIGNING', 'FINANCE_', 'WALLET_', 'LEDGER_',
    'supabase migration', 'supabase functions deploy', 'wrangler\\s+(?:deploy|versions?)', 'eas update',
    '\\bauthority-issue\\b', '\\bauthority-publish\\b',
  ]) assert.doesNotMatch(observer, new RegExp(forbidden, 'iu'));
});

test('authority observation verifies the independent protected runtime closure before receiving the Supabase token', () => {
  const observer = job('authority-observation', 'authority-issue');
  const closureStart = observer.indexOf('- name: Verify protected private runtime closure before observation');
  const installStart = observer.indexOf('- name: Install exact private runtime dependency without scripts before observation');
  const captureStart = observer.indexOf('- name: Capture one sanitized B2 authority observation');
  const tokenStart = observer.indexOf('SUPABASE_ACCESS_TOKEN:');
  assert.ok(closureStart > 0, 'protected closure step missing');
  assert.ok(installStart > closureStart, 'dependency installation must follow the protected closure proof');
  assert.ok(captureStart > installStart, 'capture must follow exact dependency installation');
  assert.ok(tokenStart > captureStart, 'Supabase token must be scoped only after the protected closure proof');
  const closureStep = observer.slice(closureStart, installStart);
  assert.match(closureStep, /NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256:\s*\$\{\{ vars\.NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256 \}\}/u);
  assert.match(closureStep, /NELYON_AUTHORITY_OBSERVE_RUNTIME_BOOTSTRAP_BEGIN/u);
  assert.match(closureStep, /scripts\/nelyon-b2-function-deployment-proof\.mjs/u);
  assert.match(closureStep, /scripts\/nelyon-production-snapshot-adapter\.mjs/u);
  assert.match(closureStep, /timingSafeEqual/u);
  assert.doesNotMatch(closureStep, /SUPABASE_ACCESS_TOKEN/u);
  assert.deepEqual(bootstrapMembers(closureStep, 'OBSERVE'), privateRuntimeClosureMemberPaths());
  const installation = observer.slice(installStart, captureStart);
  assert.match(installation, /run:\s*npm ci --ignore-scripts/u);
  assert.doesNotMatch(installation, /npm install|SUPABASE_ACCESS_TOKEN/u);
  assert.equal((observer.match(/NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256:\s*\$\{\{ vars\.NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256 \}\}/gu) ?? []).length, 1);
});

test('authority observation validates exact invocation before capture and retains only sanitized evidence', () => {
  const observer = job('authority-observation', 'authority-issue');
  assert.match(observer, /node-version:\s*'24\.21\.0'/u);
  assert.match(observer, /AUTHORITY_OBSERVE_READ_ONLY/u);
  assert.match(observer, /GITHUB_ACTOR/u);
  assert.match(observer, /GITHUB_TRIGGERING_ACTOR/u);
  assert.match(observer, /refs\/heads\/main/u);
  assert.match(observer, /INPUT_AUTHORITY_INTEGRATION_BASE_SHA[\s\S]*109395035d13ba3db8d338dc3b2524191defe873/u);
  assert.match(observer, /authority-observe[\s\S]*--policy[\s\S]*--approved-sha[\s\S]*--approved-tree[\s\S]*--integration-base-sha[\s\S]*--preissuance-output[\s\S]*--verification-output/u);
  assert.match(observer, /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/u);
  const observationUploadStart = observer.indexOf('- name: Upload sanitized authority observation');
  const preissuanceUploadStart = observer.indexOf('- name: Upload sanitized authority preissuance');
  const cleanupStart = observer.indexOf('- name: Clean authority observation scratch');
  assert.ok(observationUploadStart >= 0 && preissuanceUploadStart > observationUploadStart
    && cleanupStart > preissuanceUploadStart);
  const observationUpload = observer.slice(observationUploadStart, preissuanceUploadStart);
  const preissuanceUpload = observer.slice(preissuanceUploadStart, cleanupStart);
  assert.match(observationUpload, /name:\s*nelyon-b2-authority-observation-\$\{\{ github\.run_id \}\}/u);
  assert.match(observationUpload, /path:\s*\$\{\{ runner\.temp \}\}\/nelyon-b2-authority-observation\/observation\.json/u);
  assert.doesNotMatch(observationUpload, /preissuance\.json/u);
  assert.match(preissuanceUpload, /name:\s*nelyon-b2-authority-preissuance-\$\{\{ github\.run_id \}\}/u);
  assert.match(preissuanceUpload, /path:\s*\$\{\{ runner\.temp \}\}\/nelyon-b2-authority-observation\/preissuance\.json/u);
  assert.doesNotMatch(preissuanceUpload, /observation\.json/u);
  for (const upload of [observationUpload, preissuanceUpload]) {
    assert.match(upload, /retention-days:\s*1/u);
    assert.match(upload, /if-no-files-found:\s*error/u);
    assert.match(upload, /compression-level:\s*0/u);
  }
  assert.match(observer, /if:\s*\$\{\{ always\(\) \}\}/u);
  assert.match(observer, /rm -rf "\$RUNNER_TEMP\/nelyon-b2-authority-observation"/u);
  assert.match(observer, /AUTHORITY_OBSERVATION_RESULTS:[\s\S]*authority_observation_upload\.outcome[\s\S]*authority_preissuance_upload\.outcome[\s\S]*authority_observation_cleanup\.outcome/u);
  assert.match(observer, /success\|success\|success\|success\|success/u);
  assert.doesNotMatch(workflow, /authority_prepare/u);
});
