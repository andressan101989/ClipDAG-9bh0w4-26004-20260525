import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, sign as signRaw, verify as verifyRaw } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import * as issuerModule from '../scripts/nelyon-private-authority-issuer.mjs';
import { B2_AI_HANDOFF_V42_ADOPTION, B2_AI_HANDOFF_V42_ADOPTION_SHA256 } from '../scripts/nelyon-b2-function-deployment-proof.mjs';

import {
  B2_AUTHORITY_INTEGRATION_BASE_SHA,
  classifyB2AuthorityIssuanceDescriptor,
  computeB2AuthorityPreissuance,
  createB2AuthorityIssuanceGithubObserver,
  issueB2PrivateAuthority,
  prepareB2AuthorityIssuance,
  readB2AuthorityIssuanceDiagnostic,
  readB2AuthorityPreparationSummary,
  readTrustedB2AuthorityApproval,
  readTrustedB2AuthorityObservation,
  verifyB2ApprovedDescriptorRenewalBoundary,
} from '../scripts/nelyon-private-authority-issuer.mjs';
import { canonicalJson } from '../scripts/nelyon-production-release.mjs';
import { runB2ExplicitConnection, readB2ExplicitConnectionDiagnostic } from '../scripts/nelyon-b2-explicit-connection.mjs';
import * as authorityCli from '../scripts/nelyon-private-authority-cli.mjs';
import { createR2B2CheckpointArchive, createR2PrivateAuthorityPublisher } from '../scripts/nelyon-private-authority-provider.mjs';
import { createB2ReleaseEvidenceRenewal, planReadOnlyMigrations } from '../scripts/nelyon-production-snapshot-adapter.mjs';
import { b2SyntheticCompleteSuccessorCatalog } from './fixtures/nelyonB2CompleteAuthorityFixture.mjs';

const REPOSITORY = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
const WORKFLOW = '.github/workflows/nelyon-production-release.yml';
const SHA = '1'.repeat(40);
const TREE = '2'.repeat(40);
const OBSERVATION_RUN = '9001';
const ISSUE_RUN = '9002';
const OWNER_ID = 1234567;
const OBSERVATION_JOB_ID = 9101;
const ISSUE_JOB_ID = 9102;
const ARTIFACT_ID = 9201;
const DESCRIPTOR_PATH = '.github/nelyon-web-control-centers-b2-release-descriptor.json';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonicalBytes = value => Buffer.from(`${canonicalJson(value)}\n`, 'utf8');

test('reviewed material resolves before an observation and matches the material of two fresh observations', () => {
  const repo = createCandidateRepositoryFixture({ historical: true });
  try {
    const input = { repositoryRoot: repo.repositoryRoot, approvedSha: repo.approvedSha,
      approvedTreeSha: repo.approvedTreeSha, integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA };
    const material = issuerModule.prepareB2ReleaseMaterialScope(input);
    const early = observation(input);
    const { observationSha256: _originalDigest, ...renewedBody } = structuredClone(early);
    renewedBody.backup.evidenceSha256 = 'b'.repeat(64);
    const late = { ...renewedBody, observationSha256: hash(Buffer.from(canonicalJson(renewedBody))) };
    const earlySummary = issuerModule.prepareB2AuthorityPreissuanceFromVerifiedObservation({ ...input, observation: early });
    const lateSummary = issuerModule.prepareB2AuthorityPreissuanceFromVerifiedObservation({ ...input, observation: late });
    assert.notEqual(earlySummary.releaseId, lateSummary.releaseId);
    assert.equal(earlySummary.preissuance.contract.publicContractSha256, material.scope.publicContractSha256);
    assert.equal(lateSummary.preissuance.contract.publicContractSha256, material.scope.publicContractSha256);
    assert.equal(lateSummary.preissuance.contract.manifestSha256, material.scope.manifestSha256);
    assert.deepEqual(earlySummary.functionInventory, { before: 34, after: 35 });
    assert.equal(material.manifest.migration.path, 'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql');
    assert.deepEqual(material.manifest.cron, { name: 'process-scheduled-publications-b2', schedule: '* * * * *',
      command: 'select public.wake_scheduled_publications_b2_v1()' });
    assert.match(material.releaseId, /^nelyon-b2-v2-[0-9a-f]{64}$/u);
    assert.equal(material.releaseId, issuerModule.prepareB2ReleaseMaterialScope(input).releaseId);
    assert.throws(() => issuerModule.prepareB2ReleaseMaterialScope({ ...input, observation: late }));
  } finally {
    repo.cleanup();
  }
});

test('runtime correction Git boundary accepts three reviewed infrastructure-only links and rejects productive or unrelated drift', () => {
  const repo = createCandidateRepositoryFixture({ isolated: true });
  try {
    const root = repo.repositoryRoot;
    const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=B2 fixture',
      '-c', 'user.email=b2-fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const check = correctionSha => authorityCli.prepareProtectedB2RuntimeCorrection({
      repositoryRoot: root, approvedSha: repo.approvedSha, correctionSha,
    });
    const commit = (file, suffix) => {
      const target = path.join(root, file);
      writeFileSync(target, readFileSync(target, 'utf8') + suffix, 'utf8');
      git('add', '--', file);
      git('commit', '-m', 'synthetic runtime correction boundary');
      return git('rev-parse', 'HEAD');
    };
    const infrastructure = 'scripts/nelyon-private-authority-cli.mjs';
    const direct = commit(infrastructure, '\n// Synthetic closure correction fixture.\n');
    const { material, correctedMaterial } = check(direct);
    assert.equal(material.scope.reviewedSourceSha, repo.approvedSha);
    assert.equal(correctedMaterial.scope.reviewedSourceSha, direct);
    assert.deepEqual(correctedMaterial.manifest, material.manifest);
    assert.equal(correctedMaterial.scope.manifestSha256, material.scope.manifestSha256);
    assert.equal(correctedMaterial.scope.policySha256, material.scope.policySha256);
    assert.notEqual(correctedMaterial.scope.runtimeClosureSha256, material.scope.runtimeClosureSha256);
    const indirect = commit('scripts/nelyon-b2-explicit-connection.mjs', '\n// Synthetic inventory correction.\n');
    const linked = check(indirect);
    assert.equal(linked.material.scope.reviewedSourceSha, repo.approvedSha);
    assert.equal(linked.firstCorrectedMaterial.scope.reviewedSourceSha, direct);
    assert.deepEqual(linked.firstCorrectedMaterial.manifest, material.manifest);
    assert.equal(linked.correctedMaterial.scope.reviewedSourceSha, indirect);
    assert.deepEqual(linked.correctedMaterial.manifest, material.manifest);
    assert.notEqual(linked.correctedMaterial.scope.runtimeClosureSha256, correctedMaterial.scope.runtimeClosureSha256);
    const readback = commit('scripts/nelyon-production-snapshot-adapter.mjs', '\n// Synthetic hosted readback correction.\n');
    const chained = check(readback);
    assert.equal(chained.material.scope.reviewedSourceSha, repo.approvedSha);
    assert.equal(chained.firstCorrectedMaterial.scope.reviewedSourceSha, direct);
    assert.equal(chained.secondCorrectedMaterial.scope.reviewedSourceSha, indirect);
    assert.equal(chained.correctedMaterial.scope.reviewedSourceSha, readback);
    assert.deepEqual(chained.correctedMaterial.manifest, material.manifest);
    assert.notEqual(chained.correctedMaterial.scope.runtimeClosureSha256, linked.correctedMaterial.scope.runtimeClosureSha256);
    assert.throws(() => check(commit(infrastructure, '// Fourth, unauthorized correction.\n')));
    for (const [file, suffix] of [
      [material.manifest.migration.path, '\n-- Synthetic SQL drift.\n'],
      ['.github/nelyon-production-release-policy.json', '\n'],
      ['README.md', '\nSynthetic unrelated drift.\n'],
    ]) {
      git('switch', '--detach', indirect);
      assert.throws(() => check(commit(file, suffix)));
    }
    git('switch', '--detach', direct);
    for (const [file, suffix] of [
      [material.manifest.migration.path, '\n-- Synthetic SQL drift.\n'],
      ['.github/nelyon-production-release-policy.json', '\n'],
      ['README.md', '\nSynthetic unrelated drift.\n'],
    ]) {
      git('switch', '--detach', direct);
      assert.throws(() => check(commit(file, suffix)));
    }
    git('switch', '--detach', repo.approvedSha);
    const side = commit(infrastructure, '\n// Competing lineage.\n');
    git('switch', '--detach', direct);
    git('merge', '--no-ff', '--strategy=ours', '-m', 'synthetic merge boundary', side);
    assert.throws(() => check(git('rev-parse', 'HEAD')));
    for (const [file, suffix] of [
      [material.manifest.migration.path, '\n-- Synthetic SQL drift.\n'],
      ['.github/nelyon-production-release-policy.json', '\n'],
      ['README.md', '\nSynthetic unrelated drift.\n'],
    ]) {
      git('switch', '--detach', repo.approvedSha);
      assert.throws(() => check(commit(file, suffix)));
    }
    assert.throws(() => check(repo.approvedSha));
  } finally {
    repo.cleanup();
  }
});

function materialIdentityInput() {
  return { repository: REPOSITORY, workflowPath: WORKFLOW, environment: 'production',
    projectRef: 'aewwdlvbwpczqyvkwvvj', reviewedSourceSha: SHA, reviewedSourceTreeSha: TREE,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA, baselineSha: '3'.repeat(40),
    publicContractSha256: '4'.repeat(64), manifestSha256: '5'.repeat(64), policySha256: '6'.repeat(64),
    runtimeClosureSha256: '7'.repeat(64) };
}

test('material identity changes for every reviewed digest and rejects technical and wrong-target fields', () => {
  const input = materialIdentityInput();
  const compute = issuerModule.computeB2ReleaseMaterialScope;
  const original = compute(input);
  for (const name of ['reviewedSourceSha', 'reviewedSourceTreeSha', 'baselineSha', 'publicContractSha256',
    'manifestSha256', 'policySha256', 'runtimeClosureSha256']) {
    assert.notEqual(compute({ ...input, [name]: 'a'.repeat(input[name].length) }).releaseId, original.releaseId, name);
  }
  assert.equal(compute(Object.fromEntries(Object.entries(input).reverse())).releaseId, original.releaseId);
  for (const extra of ['observationSha256', 'expiresAt', 'runId', 'credential']) {
    assert.throws(() => compute({ ...input, [extra]: 'excluded' }), { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED' });
  }
  assert.throws(() => compute({ ...input, projectRef: 'bbbbbbbbbbbbbbbbbbbb' }));
  assert.throws(() => compute({ ...input, environment: 'staging' }));
});

test('baseline readback requires the exact signed policy-only commit merged by the authenticated owner', async () => {
  const currentSha = '7'.repeat(40);
  const currentTreeSha = '8'.repeat(40);
  const dispatchedAt = '2026-12-06T11:32:25.021Z';
  const policyPath = '.github/nelyon-production-release-policy.json';
  const expectedHeadSha = '9'.repeat(40);
  const blobSha = 'a'.repeat(40);
  const policyBytes = Buffer.from('{"verified":true}\n');
  const dispatch = { pullRequestNumber: '201', expectedHeadSha, policySha256: hash(policyBytes),
    authorId: String(OWNER_ID + 1), ownerId: String(OWNER_ID) };
  const owner = { id: OWNER_ID, login: 'andressan101989' };
  const base = { ref: 'main', repo: { full_name: REPOSITORY } };
  const good = {
    '': { full_name: REPOSITORY, owner },
    '/branches/main': { name: 'main', protected: true, commit: { sha: currentSha } },
    ['/commits/' + currentSha]: {
      sha: currentSha, commit: { tree: { sha: currentTreeSha }, verification: { verified: true, reason: 'valid' } },
      parents: [{ sha: SHA }], files: [{ filename: policyPath, status: 'modified', sha: blobSha }],
    },
    ['/commits/' + currentSha + '/pulls']: [{ number: 201, merge_commit_sha: currentSha, base }],
    '/pulls/201': { number: 201, state: 'closed', draft: false, merged: true, merge_commit_sha: currentSha, base,
      head: { sha: expectedHeadSha, repo: { full_name: REPOSITORY } },
      merged_at: '2026-12-06T11:32:27Z', merged_by: owner, user: { id: OWNER_ID + 1 } },
    ['/git/blobs/' + blobSha]: { sha: blobSha, encoding: 'base64', size: policyBytes.length,
      content: policyBytes.toString('base64') },
  };
  function verify(routes, checkedDispatch = dispatch) {
    const observer = createB2AuthorityIssuanceGithubObserver({ repository: REPOSITORY,
      workflowPath: WORKFLOW, apiOrigin: 'https://api.github.com', githubToken: 'synthetic-only',
      fetchImpl: async (url, init) => {
        assert.equal(init.method, 'GET');
        assert.equal(init.redirect, 'error');
        const route = new URL(url).pathname.slice(('/repos/' + REPOSITORY).length);
        return routes[route] === undefined ? new Response(null, { status: 404 }) : Response.json(routes[route]);
      } });
    return observer.verifyPersistentBaselineCommit({ approvedSha: SHA, currentSha, currentTreeSha, dispatchedAt,
      dispatch: checkedDispatch });
  }
  assert.equal((await verify(good)).source, 'owner-control-plane');
  for (const mutate of [
    routes => { routes['/branches/main'].protected = false; },
    routes => { routes['/commits/' + currentSha].commit.verification.verified = false; },
    routes => { routes['/commits/' + currentSha].files.push({ filename: 'supabase/config.toml', status: 'modified' }); },
    routes => { routes['/commits/' + currentSha + '/pulls'] = []; },
    routes => { routes['/commits/' + currentSha + '/pulls'][0].number = 202; },
    routes => { routes['/pulls/201'].number = 202; },
    routes => { routes['/pulls/201'].head.sha = 'b'.repeat(40); },
    routes => { routes['/pulls/201'].head.repo.full_name = 'another-owner/another-repo'; },
    routes => { routes['/pulls/201'].merged_by.id += 1; },
    routes => { routes['/pulls/201'].user.id += 1; },
    routes => { routes['/pulls/201'].merged_at = '2026-12-06T11:32:24Z'; },
    routes => { routes['/pulls/201'].merged_at = '2026-12-06T11:32:25Z'; },
    routes => { routes['/git/blobs/' + blobSha].content = Buffer.from('{"verified":false}').toString('base64'); },
  ]) {
    const changed = structuredClone(good);
    mutate(changed);
    await assert.rejects(verify(changed));
  }
  await assert.rejects(verify(good, { ...dispatch, authorId: String(OWNER_ID) }));
  await assert.rejects(verify(good, { ...dispatch, ownerId: String(OWNER_ID + 2) }));
  await assert.rejects(verify(good, { ...dispatch, policySha256: 'f'.repeat(64) }));
  await assert.rejects(verify(good, { ...dispatch, unscoped: true }));
});

function baselineMergeFixture() {
  const head = '8'.repeat(40);
  const blob = '9'.repeat(40);
  const policyPath = '.github/nelyon-production-release-policy.json';
  const bytes = Buffer.from('{"candidate":true}\n');
  const owner = { id: OWNER_ID, login: 'andressan101989' };
  const repo = { full_name: REPOSITORY, owner, allow_squash_merge: true };
  const workflowPath = '.github/workflows/nelyon-main-base-verification.yml';
  const checkName = 'nelyon-main-base-proof';
  const runQuery = '/actions/workflows/490/runs?event=pull_request&head_sha=' + head + '&per_page=1';
  const checkUrl = `https://api.github.com/repos/${REPOSITORY}/check-runs/492`;
  const routes = new Map([
    ['/user', owner], ['', repo],
    ['/branches/main', { name: 'main', protected: true, commit: { sha: SHA } }],
    ['/branches/main/protection', { enforce_admins: { enabled: true },
      required_linear_history: { enabled: true }, required_pull_request_reviews: {},
      required_status_checks: { strict: true, checks: [{ context: checkName, app_id: 15368 }] },
      allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } }],
    ['/pulls/201', { number: 201, state: 'open', merged: false, draft: false, auto_merge: null,
      user: { id: OWNER_ID + 1 }, base: { ref: 'main', sha: SHA, repo }, head: { sha: head, repo } }],
    ['/commits/' + head, { sha: head, parents: [{ sha: SHA }],
      commit: { verification: { verified: true, reason: 'valid' } },
      files: [{ filename: policyPath, status: 'modified', sha: blob }] }],
    ['/git/blobs/' + blob, { sha: blob, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }],
    ['/actions/workflows/nelyon-main-base-verification.yml', { id: 490, path: workflowPath, state: 'active' }],
    [runQuery, { workflow_runs: [{ id: 491, workflow_id: 490, run_attempt: 1, path: workflowPath,
      event: 'pull_request', head_sha: head, status: 'completed', conclusion: 'success',
      pull_requests: [{ number: 201, head: { sha: head }, base: { ref: 'main', sha: SHA } }] }] }],
    ['/actions/runs/491/attempts/1/jobs?per_page=100', { total_count: 1, jobs: [{ id: 492, name: checkName,
      head_sha: head, status: 'completed', conclusion: 'success', check_run_url: checkUrl }] }],
    ['/check-runs/492', { id: 492, name: checkName, app: { id: 15368 }, head_sha: head,
      status: 'completed', conclusion: 'success' }],
  ]);
  const fetchImpl = async (url, init) => {
    const { origin, pathname, search } = new URL(url);
    assert.equal(origin, 'https://api.github.com');
    const pathName = pathname.replace('/repos/' + REPOSITORY, '') + search;
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer synthetic-owner-only');
    if (pathName === '/graphql') {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['content-type'], 'application/json');
      assert.ok(init.signal instanceof AbortSignal);
      assert.deepEqual(JSON.parse(init.body), { query: 'query { repository(owner:"andressan101989",name:"ClipDAG-9bh0w4-26004-20260525"){ nameWithOwner squashMergeAllowed viewerPermission } }' });
    } else assert.equal(init.method, 'GET');
    return routes.has(pathName) ? Response.json(routes.get(pathName)) : new Response(null, { status: 404 });
  };
  const input = { approvedSha: SHA, pullRequestNumber: '201', expectedHeadSha: head,
    policySha256: hash(bytes), authorId: String(OWNER_ID + 1) };
  return { input, options: { githubToken: 'synthetic-owner-only', fetchImpl }, routes, runQuery, checkName, workflowPath };
}

test('owner baseline preflight authenticates an exact signed policy-only PR without writing', async () => {
  const { input, options, routes, runQuery, checkName, workflowPath } = baselineMergeFixture();
  const head = input.expectedHeadSha;
  const verify = issuerModule.createB2BaselineMergePreflight(options);
  assert.deepEqual(await verify(input), { ...input, ownerId: String(OWNER_ID), checkWorkflowRunId: '491', checkRunId: '492' });

  routes.get('/branches/main').commit.sha = 'f'.repeat(40);
  await assert.rejects(() => verify(input));
  routes.get('/branches/main').commit.sha = SHA;
  routes.get('/branches/main/protection').required_status_checks.strict = false;
  await assert.rejects(() => verify(input));
  routes.get('/branches/main/protection').required_status_checks.strict = true;
  const [requiredCheck] = routes.get('/branches/main/protection').required_status_checks.checks;
  requiredCheck.app_id = -1;
  await assert.rejects(() => verify(input));
  requiredCheck.app_id = 15368;
  requiredCheck.context = 'unrelated-check';
  await assert.rejects(() => verify(input));
  requiredCheck.context = checkName;
  const [run] = routes.get(runQuery).workflow_runs;
  run.path = '.github/workflows/unrelated.yml';
  await assert.rejects(() => verify(input));
  run.path = workflowPath;
  run.pull_requests[0].base.sha = 'f'.repeat(40);
  await assert.rejects(() => verify(input));
  run.pull_requests[0].base.sha = SHA;
  routes.get('/check-runs/492').conclusion = 'skipped';
  await assert.rejects(() => verify(input));
  routes.get('/check-runs/492').conclusion = 'success';
  routes.get('/commits/' + head).commit.verification = { verified: false, reason: 'unsigned' };
  await assert.rejects(() => verify(input));
  routes.get('/commits/' + head).commit.verification = { verified: true, reason: 'valid' };
  await assert.rejects(() => verify({ ...input, policySha256: '0'.repeat(64) }));
  await assert.rejects(() => verify({ ...input, authorId: '9000' }));
  routes.get('/pulls/201').user.id = OWNER_ID;
  await assert.rejects(() => verify(input));
});

test('owner baseline preflight proves omitted squash setting with exact read-only GraphQL provider evidence', async () => {
  const { input, options, routes } = baselineMergeFixture();
  const verify = issuerModule.createB2BaselineMergePreflight(options);
  const repo = routes.get('');
  const proof = { data: { repository: {
    nameWithOwner: REPOSITORY, squashMergeAllowed: true, viewerPermission: 'ADMIN',
  } } };
  routes.set('/graphql', proof);

  // An explicitly false or invalid REST setting must never use GraphQL to override it.
  for (const invalid of [false, null, 'true', 1]) {
    repo.allow_squash_merge = invalid;
    await assert.rejects(() => verify(input));
  }
  delete repo.allow_squash_merge;
  assert.deepEqual(await verify(input), { ...input, ownerId: String(OWNER_ID), checkWorkflowRunId: '491', checkRunId: '492' });
  for (const invalid of [
    { ...proof, errors: [{ message: 'denied' }] },
    { ...proof, errors: null }, { data: { repository: null } }, {},
    { data: { repository: { ...proof.data.repository, nameWithOwner: 'another/repo' } } },
    { data: { repository: { ...proof.data.repository, squashMergeAllowed: false } } },
    { data: { repository: { ...proof.data.repository, squashMergeAllowed: 'true' } } },
    { data: { repository: { ...proof.data.repository, viewerPermission: 'WRITE' } } },
  ]) {
    routes.set('/graphql', invalid);
    await assert.rejects(() => verify(input));
  }
  routes.delete('/graphql');
  await assert.rejects(() => verify(input));
  routes.set('/graphql', proof);
  routes.get('/branches/main').commit.sha = 'f'.repeat(40);
  await assert.rejects(() => verify(input));
});

function baselineMergeTransport({ merger = { login: 'andressan101989', id: OWNER_ID },
  provider = () => Response.json({ merged: true, sha: 'f'.repeat(40) }) } = {}) {
  const fixture = baselineMergeFixture();
  const events = [];
  const merge = issuerModule.createB2BaselineMergeExecutor({ githubToken: fixture.options.githubToken,
    githubMergeToken: 'synthetic-merge-only', fetchImpl: async (url, init) => {
      const { origin, pathname } = new URL(url);
      assert.equal(origin, 'https://api.github.com');
      assert.equal(init.redirect, 'error');
      if (init.headers.authorization === 'Bearer synthetic-merge-only') {
        if (init.method === 'GET' && pathname === '/user') {
          events.push('merger');
          return Response.json(merger);
        }
        events.push('PUT');
        assert.equal(init.method, 'PUT');
        assert.equal(pathname, '/repos/' + REPOSITORY + '/pulls/201/merge');
        assert.deepEqual(JSON.parse(init.body), { sha: '8'.repeat(40), merge_method: 'squash' });
        assert.equal(init.headers['content-type'], 'application/json');
        assert.ok(init.signal instanceof AbortSignal);
        return provider();
      }
      events.push(pathname);
      return fixture.options.fetchImpl(url, init);
    } });
  return { ...fixture, merge, events };
}

test('baseline merge executor binds the same owner and uses exact-head squash immediately after the dispatch fence', async () => {
  const { merge, input, events } = baselineMergeTransport();
  const verifyDispatch = async () => {
    events.push('verified-dispatch');
    input.expectedHeadSha = '0'.repeat(40);
  };
  const prepared = await merge(input);
  assert.ok(!events.includes('PUT'));
  assert.equal(await prepared.launch(verifyDispatch), 'f'.repeat(40));
  await assert.rejects(prepared.launch(verifyDispatch));
  assert.deepEqual(events.slice(-4), ['/repos/' + REPOSITORY + '/check-runs/492', 'merger', 'verified-dispatch', 'PUT']);
  assert.equal(events.filter(event => event === 'PUT').length, 1);
});

test('baseline merge executor never dispatches on stale preflight, owner mismatch or blocked permit', async () => {
  const blocked = { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED', message: 'B2 authority issuance blocked' };
  const stale = baselineMergeTransport();
  stale.routes.get('/branches/main').commit.sha = 'f'.repeat(40);
  await assert.rejects(stale.merge(stale.input), blocked);
  assert.ok(!stale.events.includes('merger'));

  const wrongOwner = baselineMergeTransport({ merger: { login: 'andressan101989', id: OWNER_ID + 1 } });
  await assert.rejects(wrongOwner.merge(wrongOwner.input), blocked);
  assert.equal(wrongOwner.events.at(-1), 'merger');

  const revoked = baselineMergeTransport();
  const prepared = await revoked.merge(revoked.input);
  await assert.rejects(prepared.launch(() => { throw new Error('sensitive permit details'); }), blocked);
  assert.equal(revoked.events.at(-1), 'merger');
  assert.ok([stale, wrongOwner, revoked].every(item => !item.events.includes('PUT')));

  const noVerifier = baselineMergeTransport();
  const noVerifierPreparation = await noVerifier.merge(noVerifier.input);
  const initialCalls = noVerifier.events.length;
  await assert.rejects(noVerifierPreparation.launch(new Proxy(() => {}, {})), blocked);
  assert.equal(noVerifier.events.length, initialCalls);

  const advanced = baselineMergeTransport();
  const advancedPreparation = await advanced.merge(advanced.input);
  advanced.routes.get('/branches/main').commit.sha = 'f'.repeat(40);
  await assert.rejects(advancedPreparation.launch(() => assert.fail('stale base reached the dispatch gate')), blocked);
  assert.ok(!advanced.events.includes('PUT'));
});

test('baseline merge executor sanitizes refused and ambiguous sends and does not retry them', async () => {
  const blocked = { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED', message: 'B2 authority issuance blocked' };
  for (const provider of [
    () => Response.json({ message: 'sensitive provider denial' }, { status: 405 }),
    () => Response.json({ merged: false, sha: 'f'.repeat(40) }),
    () => Response.json({ merged: true, sha: 'malformed' }),
    () => { throw new Error('sensitive transport credentials'); },
  ]) {
    const { merge, input, events } = baselineMergeTransport({ provider });
    const prepared = await merge(input);
    await assert.rejects(prepared.launch(async () => {}), blocked);
    await assert.rejects(prepared.launch(async () => {}), blocked);
    assert.equal(events.filter(event => event === 'PUT').length, 1);
  }
});

test('the owner control plane verifies both live environment pins with no write capability', async () => {
  const input = { policySha256: '3'.repeat(64), runtimeClosureSha256: '4'.repeat(64) };
  const values = new Map([
    ['NELYON_RELEASE_POLICY_SHA256', input.policySha256],
    ['NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256', input.runtimeClosureSha256],
  ]);
  const reads = [];
  const observer = createB2AuthorityIssuanceGithubObserver({ repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com', githubToken: 'synthetic-read-only', fetchImpl: async (url, init) => {
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.ok(url.startsWith('https://api.github.com/repos/' + REPOSITORY + '/environments/production/variables/'));
      const name = url.split('/').at(-1);
      reads.push(name);
      return values.has(name) ? Response.json({ name, value: values.get(name) }) : new Response(null, { status: 404 });
    } });
  await observer.verifyPersistentBaselinePins(input);
  assert.deepEqual(reads.sort(), [...values.keys()].sort());
  values.set('NELYON_RELEASE_POLICY_SHA256', '5'.repeat(64));
  await assert.rejects(observer.verifyPersistentBaselinePins(input));
  values.set('NELYON_RELEASE_POLICY_SHA256', input.policySha256);
  values.delete('NELYON_PRIVATE_AUTHORITY_RUNTIME_CLOSURE_SHA256');
  await assert.rejects(observer.verifyPersistentBaselinePins(input));
});

test('the production workflow cannot enter the owner baseline preflight', () => {
  const previous = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = 'true';
  try {
    assert.throws(() => authorityCli.inspectProtectedB2OwnerBaseline({}), { message: 'blocked' });
    assert.throws(() => authorityCli.promoteProtectedB2OwnerBaseline({}), { message: 'blocked' });
    assert.throws(() => authorityCli.inspectProtectedB2OwnerBaselineSuccessor({}), { message: 'blocked' });
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
});

test('persistent consent requires the exact protected review and remains revocable across new runs', async t => {
  const materialInput = materialIdentityInput();
  const { releaseId } = issuerModule.computeB2ReleaseMaterialScope(materialInput);
  const consentEnvironment = { name: 'nelyon-release-owner-consent', id: 713 };
  const runId = '9020';
  const approval = { state: 'approved', comment: `NELYON_RELEASE_V2_APPROVE ${releaseId}`,
    user: { login: 'andressan101989', id: OWNER_ID }, environments: [consentEnvironment] };
  function observer({ record = approval, attempt = 1, reviewSha = SHA, canBypass = false,
    actorId = 913, decision = 'approve', currentMain = SHA, ancestor = true, mainProtected = true,
    executionMode = 'plan', executionJob = 'Plan reviewed B2 material with persistent consent',
    executionCompleted = false, executionSha = SHA, reviewMaterial = materialInput, reviewRunId = runId,
    reviewTimestamp = '2026-11-22T11:32:00Z', reviewEnvironmentId = 713 } = {}) {
    const reviewReleaseId = issuerModule.computeB2ReleaseMaterialScope(reviewMaterial).releaseId;
    const executionStatus = executionCompleted ? 'completed' : 'in_progress';
    const executionConclusion = executionCompleted ? 'success' : null;
    const endpoints = new Map([
      ['', { full_name: REPOSITORY, owner: { login: 'andressan101989', id: OWNER_ID } }],
      [`/actions/runs/${reviewRunId}`, { id: Number(reviewRunId), run_attempt: attempt, head_sha: reviewSha,
        head_branch: 'main', path: WORKFLOW, event: 'workflow_dispatch', status: 'completed',
        conclusion: 'success', display_title: `Nelyon B2 consent | ${decision} | ${reviewReleaseId}`,
        actor: { id: actorId }, triggering_actor: { id: actorId },
        repository: { full_name: REPOSITORY }, updated_at: reviewTimestamp }],
      [`/actions/runs/${reviewRunId}/approvals`, [record]],
      [`/actions/runs/${reviewRunId}/attempts/1/jobs`, { total_count: 1, jobs: [{
        id: 9030, run_id: Number(reviewRunId), run_attempt: 1, head_sha: reviewSha, status: 'completed',
        conclusion: 'success', name: 'Record persistent B2 owner consent',
      }] }],
      [`/git/commits/${reviewMaterial.reviewedSourceSha}`, { sha: reviewMaterial.reviewedSourceSha,
        tree: { sha: reviewMaterial.reviewedSourceTreeSha } }],
      ['/git/ref/heads/main', { ref: 'refs/heads/main', object: { type: 'commit', sha: currentMain } }],
      ['/branches/main', { name: 'main', commit: { sha: currentMain }, protected: mainProtected }],
      ['/actions/runs/9021/attempts/1', { id: 9021, run_attempt: 1, status: executionStatus,
        conclusion: executionConclusion, path: WORKFLOW, event: 'workflow_dispatch', head_branch: 'main', head_sha: executionSha,
        repository: { full_name: REPOSITORY }, actor: { id: actorId }, triggering_actor: { id: actorId },
        display_title: `Nelyon production release | release_v2_${executionMode} | ${releaseId}` }],
      ['/actions/runs/9021/attempts/1/jobs', { total_count: 1, jobs: [{ id: 9031, run_id: 9021, run_attempt: 1,
        head_sha: executionSha, status: executionStatus, conclusion: executionConclusion, name: executionJob }] }],
      [`/compare/${reviewSha}...${currentMain}`, { status: ancestor ? 'ahead' : 'diverged',
        merge_base_commit: { sha: ancestor ? reviewSha : SHA } }],
      [`/environments/${consentEnvironment.name}`, { ...consentEnvironment, id: reviewEnvironmentId, can_admins_bypass: canBypass,
        deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
        protection_rules: [{ type: 'required_reviewers', prevent_self_review: true,
          reviewers: [{ type: 'User', reviewer: { login: 'andressan101989', id: OWNER_ID } }] }] }],
      [`/environments/${consentEnvironment.name}/deployment-branch-policies`,
        { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] }],
    ]);
    return createB2AuthorityIssuanceGithubObserver({ githubToken: 'fixture-token', repository: REPOSITORY,
      workflowPath: WORKFLOW, apiOrigin: 'https://api.github.com', fetchImpl: async (url, init) => {
        assert.equal(init.method, 'GET');
        const key = new URL(url).pathname.slice(`/repos/${REPOSITORY}`.length);
        return endpoints.has(key) ? jsonResponse(endpoints.get(key)) : new Response(null, { status: 404 });
      } });
  }
  const input = { materialInput, runId, environmentId: '713', decision: 'approve' };
  const planRun = { materialInput, runId: '9021', dispatcherId: '913', stage: 'plan' };
  assert.deepEqual(await observer().verifyPersistentExecutionRun(planRun), { runId: '9021', runAttempt: 1, releaseId });
  const baselineJob = 'Reconcile protected B2 baseline with persistent consent';
  const baselinePreview = { ...planRun, stage: 'baseline', completedBaselinePreview: true };
  assert.deepEqual(await observer({ executionMode: 'baseline', executionJob: baselineJob, executionCompleted: true })
    .verifyPersistentExecutionRun(baselinePreview), { runId: '9021', runAttempt: 1, releaseId });
  const successor = { ...baselinePreview, observedBaselineSuccessorSha: TREE };
  const previewRun = { executionMode: 'baseline', executionJob: baselineJob, executionCompleted: true };
  assert.deepEqual(await observer({ ...previewRun, currentMain: TREE }).verifyPersistentExecutionRun(successor),
    { runId: '9021', runAttempt: 1, releaseId });
  await assert.rejects(observer(previewRun).verifyPersistentExecutionRun(successor));
  await assert.rejects(observer({ ...previewRun, currentMain: TREE, executionSha: TREE }).verifyPersistentExecutionRun(successor));
  await assert.rejects(observer({ ...previewRun, currentMain: TREE }).verifyPersistentExecutionRun({
    ...planRun, stage: 'baseline', observedBaselineSuccessorSha: TREE,
  }));
  await assert.rejects(observer(previewRun).verifyPersistentExecutionRun({ ...baselinePreview, observedBaselineSuccessorSha: SHA }));
  await assert.rejects(observer({ ...previewRun, currentMain: TREE }).verifyPersistentExecutionRun({
    ...successor, closureCommitSha: TREE,
  }));
  await assert.rejects(observer({ executionMode: 'baseline', executionJob: baselineJob })
    .verifyPersistentExecutionRun(baselinePreview));
  await assert.rejects(observer({ executionCompleted: true })
    .verifyPersistentExecutionRun({ ...planRun, completedBaselinePreview: true }));
  await assert.rejects(observer({ mainProtected: false }).verifyPersistentExecutionRun(planRun));
  await assert.rejects(observer({ currentMain: TREE }).verifyPersistentExecutionRun(planRun));
  await assert.rejects(observer().verifyPersistentExecutionRun({ ...planRun, dispatcherId: '914' }));
  await assert.rejects(observer().verifyPersistentExecutionRun({ ...planRun, stage: 'gate' }));
  await assert.rejects(observer().verifyPersistentExecutionRun({ ...planRun, stage: 'migrations' }));
  const authorityRun = { ...planRun, stage: 'authority' };
  const authorityJob = 'Prepare B2 technical authority with persistent consent';
  assert.deepEqual(await observer({ executionMode: 'authority', executionJob: authorityJob })
    .verifyPersistentExecutionRun(authorityRun), { runId: '9021', runAttempt: 1, releaseId });
  await assert.rejects(observer({ executionMode: 'authority' }).verifyPersistentExecutionRun(authorityRun));
  await assert.rejects(observer({ executionJob: authorityJob }).verifyPersistentExecutionRun(authorityRun));
  const migrationsRun = { ...planRun, stage: 'migrations' };
  const migrationsJob = 'Apply reviewed B2 migration with persistent consent';
  assert.deepEqual(await observer({ executionMode: 'migrations', executionJob: migrationsJob })
    .verifyPersistentExecutionRun(migrationsRun), { runId: '9021', runAttempt: 1, releaseId });
  await assert.rejects(observer({ executionMode: 'migrations', executionJob: authorityJob })
    .verifyPersistentExecutionRun(migrationsRun));
  await assert.rejects(observer({ executionMode: 'authority', executionJob: migrationsJob })
    .verifyPersistentExecutionRun(migrationsRun));
  const runtimeCorrectionSha = '8'.repeat(40);
  const correctionRun = { ...migrationsRun, runtimeCorrectionSha };
  const correctionTransport = { executionMode: 'migrations', executionJob: migrationsJob,
    executionSha: runtimeCorrectionSha, currentMain: runtimeCorrectionSha };
  assert.deepEqual(await observer(correctionTransport).verifyPersistentExecutionRun(correctionRun),
    { runId: '9021', runAttempt: 1, releaseId });
  for (const stage of ['plan', 'gate', 'authority']) {
    await assert.rejects(observer(correctionTransport).verifyPersistentExecutionRun({ ...correctionRun, stage }));
  }
  await assert.rejects(observer(correctionTransport).verifyPersistentExecutionRun({ ...correctionRun, runtimeCorrectionSha: SHA }));
  await assert.rejects(observer({ ...correctionTransport, currentMain: TREE }).verifyPersistentExecutionRun(correctionRun));
  await assert.rejects(observer({ ...correctionTransport, executionSha: SHA }).verifyPersistentExecutionRun(correctionRun));
  await assert.rejects(observer(correctionTransport).verifyPersistentExecutionRun({ ...correctionRun, closureCommitSha: TREE }));
  const correctedPreview = { ...baselinePreview, runtimeCorrectionSha };
  const correctedPreviewTransport = { ...previewRun, currentMain: runtimeCorrectionSha, executionSha: runtimeCorrectionSha };
  assert.deepEqual(await observer(correctedPreviewTransport).verifyPersistentExecutionRun(correctedPreview),
    { runId: '9021', runAttempt: 1, releaseId });
  assert.deepEqual(await observer({ ...correctedPreviewTransport, currentMain: TREE }).verifyPersistentExecutionRun({
    ...correctedPreview, observedBaselineSuccessorSha: TREE }), { runId: '9021', runAttempt: 1, releaseId });
  await assert.rejects(observer({ ...correctedPreviewTransport, currentMain: TREE }).verifyPersistentExecutionRun({
    ...correctedPreview, observedBaselineSuccessorSha: SHA }));
  await assert.rejects(observer({ actorId: OWNER_ID }).verifyPersistentExecutionRun({ ...planRun, dispatcherId: String(OWNER_ID) }));
  const authenticated = await observer().authenticatePersistentOwnerDecision(input);
  await assert.rejects(observer().authenticatePersistentOwnerDecision({ ...input, dispatcherId: '914' }));
  await assert.rejects(observer({ actorId: 915 })
    .authenticatePersistentOwnerDecision({ ...input, dispatcherId: '913' }));
  await assert.doesNotReject(() => observer().authenticatePersistentOwnerDecision({ ...input, dispatcherId: '913' }));
  const grant = issuerModule.readTrustedB2PersistentOwnerDecision(authenticated);
  assert.equal(grant.releaseId, releaseId);
  assert.equal(grant.reviewer.id, String(OWNER_ID));
  assert.equal(grant.runId, runId);
  assert.equal(grant.decision, 'approve');
  assert.equal(Object.hasOwn(grant, 'expiresAt'), false);

  await t.test('durable Ed25519 owner evidence authenticates exact claims without the original GitHub run', async () => {
    const signEvidence = issuerModule.signB2PersistentOwnerDecision;
    const authenticate = issuerModule.authenticateArchivedB2PersistentOwnerDecision;
    assert.equal(typeof signEvidence, 'function');
    assert.equal(typeof authenticate, 'function');
    const pair = generateKeyPairSync('ed25519');
    const privateKeyDerBase64 = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const publicKeyDerBase64 = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const wrongPublic = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const bytes = signEvidence(authenticated, privateKeyDerBase64);
    const options = { bytes, materialInput, dispatcherId: '913', environmentId: '713',
      runId, decision: 'approve', publicKeyDerBase64 };
    const archived = authenticate(options);
    assert.deepEqual(issuerModule.readTrustedB2PersistentOwnerDecision(archived), grant);
    assert.throws(() => signEvidence(archived, privateKeyDerBase64), { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED' });
    assert.throws(() => signEvidence(structuredClone(authenticated), privateKeyDerBase64));
    const document = JSON.parse(bytes);
    assert.deepEqual(bytes, canonicalBytes(document));
    const signedPayload = Buffer.concat([Buffer.from('nelyon:b2:persistent-owner-decision:v1\0'), canonicalBytes(document.payload)]);
    assert.equal(verifyRaw(null, signedPayload, pair.publicKey, Buffer.from(document.signatureBase64, 'base64')), true);
    assert.equal(verifyRaw(null, canonicalBytes(document.payload), pair.publicKey, Buffer.from(document.signatureBase64, 'base64')), false);
    const blocked = override => assert.throws(() => authenticate({ ...options, ...override }),
      { code: 'B2_AUTHORITY_ISSUANCE_BLOCKED' });
    for (const override of [{ publicKeyDerBase64: wrongPublic }, { dispatcherId: '914' },
      { environmentId: '714' }, { runId: '9021' }, { decision: 'revoke' },
      { materialInput: { ...materialInput, reviewedSourceSha: TREE } },
      { materialInput: { ...materialInput, runtimeClosureSha256: 'a'.repeat(64) } },
      { bytes: Buffer.from(JSON.stringify(document)) }, { bytes: Buffer.concat([bytes, Buffer.from('\n')]) },
      { bytes: Buffer.alloc(16 * 1024 + 1) }, { publicKeyDerBase64: publicKeyDerBase64 + '\n' }]) blocked(override);
    const resign = value => {
      value.signatureBase64 = signRaw(null, Buffer.concat([
        Buffer.from('nelyon:b2:persistent-owner-decision:v1\0'), canonicalBytes(value.payload),
      ]), pair.privateKey).toString('base64');
      return canonicalBytes(value);
    };
    for (const [key, value] of [['schemaVersion', 3], ['kind', 'other'], ['decision', 'other'],
      ['runAttempt', 2], ['runId', 9020], ['jobId', '0'], ['dispatcherId', String(OWNER_ID)],
      ['decisionSourceSha', TREE], ['recordedAt', '2026-02-31T00:00:00.000Z']]) {
      const changed = structuredClone(document); changed.payload.decision[key] = value;
      blocked({ bytes: resign(changed) });
    }
    for (const mutate of [
      value => { value.payload.decision.reviewer.login = 'attacker'; },
      value => { value.payload.decision.extra = true; },
      value => { value.payload.scope.owner = 'attacker'; },
      value => { value.payload.extra = true; },
      value => { value.algorithm = 'HS256'; },
      value => { value.extra = true; },
      value => { value.signatureBase64 = Buffer.alloc(64).toString('base64'); },
    ]) {
      const changed = structuredClone(document); mutate(changed);
      blocked({ bytes: canonicalBytes(changed) });
      if (changed.signatureBase64 === document.signatureBase64) blocked({ bytes: resign(changed) });
    }
    const duplicate = bytes.toString().replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
    blocked({ bytes: Buffer.from(duplicate) });
    const malformed = Buffer.from(bytes); malformed[0] = 0xff; blocked({ bytes: malformed });
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    assert.throws(() => signEvidence(authenticated, ec.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')));
    blocked({ publicKeyDerBase64: ec.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') });
    assert.throws(() => signEvidence(authenticated, privateKeyDerBase64 + '\n'));
    const trailingPublic = Buffer.concat([pair.publicKey.export({ format: 'der', type: 'spki' }), Buffer.from([0])]).toString('base64');
    blocked({ publicKeyDerBase64: trailingPublic });
    const wrongDomain = structuredClone(document);
    wrongDomain.signatureBase64 = signRaw(null, canonicalBytes(document.payload), pair.privateKey).toString('base64');
    blocked({ bytes: canonicalBytes(wrongDomain) });
    for (const key of ['reviewedSourceTreeSha', 'baselineSha', 'publicContractSha256', 'manifestSha256', 'policySha256']) {
      blocked({ materialInput: { ...materialInput, [key]: 'a'.repeat(materialInput[key].length) } });
    }
    const invalidSignature = structuredClone(document); invalidSignature.signatureBase64 += '\n';
    blocked({ bytes: canonicalBytes(invalidSignature) });
    assert.throws(() => authenticate({ ...options, unexpected: true }));
    assert.throws(() => authenticate({ ...options, dispatcherId: 913 }));

    const revoked = await observer({ record: { ...approval, comment: 'NELYON_RELEASE_V2_REVOKE ' + releaseId },
      decision: 'revoke', reviewSha: TREE, currentMain: '8'.repeat(40) })
      .authenticatePersistentOwnerDecision({ ...input, decision: 'revoke' });
    const revokeBytes = signEvidence(revoked, privateKeyDerBase64);
    const restoredRevoke = authenticate({ ...options, bytes: revokeBytes, decision: 'revoke' });
    assert.deepEqual(issuerModule.readTrustedB2PersistentOwnerDecision(restoredRevoke),
      issuerModule.readTrustedB2PersistentOwnerDecision(revoked));
    blocked({ bytes: revokeBytes });
  });
  assert.throws(() => issuerModule.readTrustedB2PersistentOwnerDecision(structuredClone(authenticated)));
  for (const options of [{ attempt: 2 }, { reviewSha: TREE }, { canBypass: true }, { actorId: OWNER_ID },
    { record: { ...approval, comment: approval.comment.replace('APPROVE', 'REVOKE') } },
    { record: { ...approval, user: { ...approval.user, id: OWNER_ID + 1 } } },
    { record: { ...approval, environments: [{ ...consentEnvironment, id: 714 }] } }]) {
    await assert.rejects(observer(options).authenticatePersistentOwnerDecision(input));
  }
  const revocation = { record: { ...approval, comment: `NELYON_RELEASE_V2_REVOKE ${releaseId}` },
    decision: 'revoke', reviewSha: TREE, currentMain: '8'.repeat(40) };
  const revoke = await observer(revocation)
    .authenticatePersistentOwnerDecision({ ...input, decision: 'revoke' });
  assert.equal(issuerModule.readTrustedB2PersistentOwnerDecision(revoke).decision, 'revoke');
  await assert.rejects(observer({ ...revocation, ancestor: false })
    .authenticatePersistentOwnerDecision({ ...input, decision: 'revoke' }));

  await t.test('one authenticated runtime correction preserves the original stamped migration fence', async () => {
    const pair = generateKeyPairSync('ed25519');
    const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const signAndRestore = (capability, reviewedMaterial, reviewId, decision = 'approve', actor = '913', envId = '713', keyPair = pair) => {
      const secret = keyPair === pair ? privateKey : keyPair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
      const pinned = keyPair === pair ? publicKey : keyPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      const bytes = issuerModule.signB2PersistentOwnerDecision(capability, secret);
      return { bytes, capability: issuerModule.authenticateArchivedB2PersistentOwnerDecision({
        bytes, materialInput: reviewedMaterial, runId: reviewId, decision,
        dispatcherId: actor, environmentId: envId, publicKeyDerBase64: pinned,
      }) };
    };
    const original = signAndRestore(authenticated, materialInput, runId);
    const correctedMaterial = { ...materialInput, reviewedSourceSha: '8'.repeat(40),
      reviewedSourceTreeSha: '9'.repeat(40), publicContractSha256: 'a'.repeat(64), runtimeClosureSha256: 'b'.repeat(64) };
    const reviewCorrected = async (reviewedMaterial = correctedMaterial, options = {}) => {
      const reviewId = options.reviewId ?? '9110';
      const reviewActor = options.actorId ?? 913, reviewEnvId = options.environmentId ?? 713;
      const correctionIdentity = issuerModule.computeB2ReleaseMaterialScope(reviewedMaterial);
      const record = { ...approval, comment: 'NELYON_RELEASE_V2_APPROVE ' + correctionIdentity.releaseId,
        environments: [{ ...consentEnvironment, id: reviewEnvId }] };
      const live = await observer({ record, reviewMaterial: reviewedMaterial, reviewRunId: reviewId,
        reviewSha: reviewedMaterial.reviewedSourceSha, currentMain: reviewedMaterial.reviewedSourceSha,
        reviewTimestamp: options.recordedAt ?? '2026-11-24T11:32:00Z',
        actorId: reviewActor, reviewEnvironmentId: reviewEnvId })
        .authenticatePersistentOwnerDecision({ materialInput: reviewedMaterial, runId: reviewId,
          environmentId: String(reviewEnvId), dispatcherId: String(reviewActor), decision: 'approve' });
      return signAndRestore(live, reviewedMaterial, reviewId, 'approve', String(reviewActor), String(reviewEnvId), options.keyPair ?? pair);
    };
    const corrected = await reviewCorrected();
    const correctedIdentity = issuerModule.computeB2ReleaseMaterialScope(correctedMaterial);
    const stateFor = (state, revision) => {
      const bytes = Buffer.from(canonicalJson(state));
      return { bytes, sha256: hash(bytes), etag: '"' + String(revision).padStart(32, '0') + '"' };
    };
    function makeStore(initial) {
      let current = structuredClone(initial), writes = 0;
      return {
        store: {
          readHead: async () => stateFor(current, current.revision),
          compareAndSwap: async (etag, bytes) => {
            assert.equal(etag, stateFor(current, current.revision).etag);
            const next = JSON.parse(bytes);
            assert.equal(issuerModule.validateB2JournalTransition(current, next), true);
            current = next;
            writes++;
            return stateFor(current, current.revision);
          },
        },
        state: () => structuredClone(current),
        writes: () => writes,
      };
    }
    const genesis = makeStore({ schemaVersion: 2, revision: 0, consents: [] });
    await issuerModule.createB2ReleaseConsentControl(genesis.store).record(original.capability, original.bytes);
    const originalRow = genesis.state().consents[0];
    const at = '2026-11-23T11:32:00.000Z';
    const checkpoints = ['plan', 'gate', 'authority', 'migrations'].map((stage, index) => ({
      stage, fence: index + 2, status: stage === 'migrations' ? 'PENDING' : 'VERIFIED',
      runId: String(9500 + index), runAttempt: 1, enteredAt: at, dispatchedAt: at,
      verifiedAt: stage === 'migrations' ? null : at, intentId: hash('intent-' + stage),
      evidenceSha256: hash('evidence-' + stage), expectedPostStateSha256: hash('state-' + stage),
    }));
    const pending = { schemaVersion: 2, revision: 10, consents: [{ ...originalRow, checkpoints }] };
    const { store, state, writes } = makeStore(pending);
    const controller = issuerModule.createB2ReleaseConsentControl(store);
    const register = () => controller.recordRuntimeCorrection(original.capability, corrected.capability, corrected.bytes);
    assert.equal(await controller.readRuntimeCorrectionReference(original.capability), null);
    await assert.rejects(controller.verifyRuntimeCorrection(original.capability, corrected.capability));
    await assert.rejects(controller.recordRuntimeCorrection(original.capability, corrected.capability, original.bytes));
    await assert.rejects(controller.recordRuntimeCorrection(authenticated, corrected.capability, corrected.bytes));
    await assert.rejects(controller.record(corrected.capability, corrected.bytes));

    for (const invalid of [
      await reviewCorrected({ ...correctedMaterial, manifestSha256: 'c'.repeat(64) }),
      await reviewCorrected({ ...correctedMaterial, policySha256: 'c'.repeat(64) }),
      await reviewCorrected({ ...correctedMaterial, baselineSha: 'c'.repeat(40) }),
      await reviewCorrected({ ...correctedMaterial, reviewedSourceSha: SHA }),
      await reviewCorrected({ ...correctedMaterial, reviewedSourceTreeSha: TREE }),
      await reviewCorrected({ ...correctedMaterial, runtimeClosureSha256: materialInput.runtimeClosureSha256 }),
      await reviewCorrected(correctedMaterial, { actorId: 914 }),
      await reviewCorrected(correctedMaterial, { environmentId: 714 }),
      await reviewCorrected(correctedMaterial, { recordedAt: '2026-11-23T11:32:00.000Z' }),
      await reviewCorrected(correctedMaterial, { keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(controller.recordRuntimeCorrection(original.capability, invalid.capability, invalid.bytes));
    const otherPair = generateKeyPairSync('ed25519');
    const foreignOriginal = signAndRestore(authenticated, materialInput, runId, 'approve', '913', '713', otherPair);
    const foreignCorrected = await reviewCorrected(correctedMaterial, { keyPair: otherPair });
    await assert.rejects(controller.recordRuntimeCorrection(foreignOriginal.capability, foreignCorrected.capability, foreignCorrected.bytes));
    assert.equal(writes(), 0);
    for (const mutate of [
      row => { row.checkpoints.at(-1).dispatchedAt = null; },
      row => { row.checkpoints.pop(); },
      row => { row.checkpoints.at(-1).status = 'VERIFIED'; row.checkpoints.at(-1).verifiedAt = at; },
      row => { row.status = 'REVOKED'; row.revocationSha256 = hash('revoked'); row.revocationReference = { runId: '9111', environmentId: '713' }; },
    ]) {
      const invalid = structuredClone(pending); mutate(invalid.consents[0]);
      const isolated = makeStore(invalid);
      await assert.rejects(issuerModule.createB2ReleaseConsentControl(isolated.store)
        .recordRuntimeCorrection(original.capability, corrected.capability, corrected.bytes));
      assert.equal(isolated.writes(), 0);
    }
    const proof = await register();
    assert.equal(writes(), 1);
    assert.equal(proof.materialSha256, correctedIdentity.sha256);
    assert.equal(proof.reviewedSourceSha, correctedMaterial.reviewedSourceSha);
    assert.equal(proof.reviewedSourceTreeSha, correctedMaterial.reviewedSourceTreeSha);
    assert.equal(proof.runtimeClosureSha256, correctedMaterial.runtimeClosureSha256);
    assert.equal(proof.migrationIntentId, checkpoints.at(-1).intentId);
    assert.equal(proof.migrationFence, checkpoints.at(-1).fence);
    assert.equal(proof.migrationExpectedPostStateSha256, checkpoints.at(-1).expectedPostStateSha256);
    assert.equal(proof.approvalReference.evidence, corrected.bytes.toString('base64'));
    const successor = state(), { runtimeCorrection, ...unchanged } = successor.consents[0];
    assert.deepEqual(unchanged, pending.consents[0]);
    assert.deepEqual(runtimeCorrection, proof);
    assert.equal(successor.consents.length, 1);
    assert.deepEqual(await register(), proof);
    assert.deepEqual(await controller.readRuntimeCorrectionReference(original.capability), proof);
    assert.deepEqual(await controller.verifyRuntimeCorrection(original.capability, corrected.capability), proof);
    assert.equal(writes(), 1);
    const other = await reviewCorrected({ ...correctedMaterial, reviewedSourceSha: 'c'.repeat(40) }, { reviewId: '9112' });
    await assert.rejects(controller.recordRuntimeCorrection(original.capability, other.capability, other.bytes));
    await assert.rejects(controller.verifyRuntimeCorrection(original.capability, other.capability));
    await assert.rejects(controller.record(corrected.capability, corrected.bytes));
    const removed = structuredClone(successor); removed.revision++; delete removed.consents[0].runtimeCorrection;
    assert.throws(() => issuerModule.validateB2JournalTransition(successor, removed));
    const combined = structuredClone(successor); combined.consents[0].checkpoints.at(-1).expectedPostStateSha256 = hash('changed');
    combined.consents[0].runtimeCorrection.migrationExpectedPostStateSha256 = hash('changed');
    assert.throws(() => issuerModule.validateB2JournalTransition(pending, combined));
    const verified = structuredClone(successor); verified.revision++;
    verified.consents[0].checkpoints.at(-1).status = 'VERIFIED';
    verified.consents[0].checkpoints.at(-1).verifiedAt = '2026-11-24T12:00:00.000Z';
    assert.equal(issuerModule.validateB2JournalTransition(successor, verified), true);
    const resumed = makeStore(verified);
    const resumedController = issuerModule.createB2ReleaseConsentControl(resumed.store);
    assert.deepEqual(await resumedController.recordRuntimeCorrection(original.capability, corrected.capability, corrected.bytes), proof);
    assert.equal(resumed.writes(), 0);
    const nextMaterial = { ...correctedMaterial, reviewedSourceSha: 'd'.repeat(40),
      reviewedSourceTreeSha: 'e'.repeat(40), publicContractSha256: 'd'.repeat(64), runtimeClosureSha256: 'e'.repeat(64) };
    const nextReview = { reviewId: '9113', recordedAt: '2026-11-25T11:32:00Z' };
    const next = await reviewCorrected(nextMaterial, nextReview);
    const nextIdentity = issuerModule.computeB2ReleaseMaterialScope(nextMaterial);
    const registerNext = (control, prior = corrected, reviewed = next, evidence = reviewed.bytes) =>
      control.recordRuntimeSuccessor(original.capability, prior.capability, reviewed.capability, evidence);
    assert.equal(await resumedController.readRuntimeSuccessorReference(original.capability), null);
    await assert.rejects(resumedController.verifyRuntimeSuccessor(original.capability, corrected.capability, next.capability));
    await assert.rejects(registerNext(controller), 'second succession requires verified migration');
    await assert.rejects(registerNext(resumedController, other));
    await assert.rejects(registerNext(resumedController, corrected, next, corrected.bytes));
    for (const invalid of [
      corrected,
      await reviewCorrected({ ...nextMaterial, reviewedSourceSha: SHA }, nextReview),
      await reviewCorrected({ ...nextMaterial, reviewedSourceSha: correctedMaterial.reviewedSourceSha }, nextReview),
      await reviewCorrected({ ...nextMaterial, reviewedSourceTreeSha: correctedMaterial.reviewedSourceTreeSha }, nextReview),
      await reviewCorrected({ ...nextMaterial, runtimeClosureSha256: correctedMaterial.runtimeClosureSha256 }, nextReview),
      await reviewCorrected({ ...nextMaterial, manifestSha256: 'c'.repeat(64) }, nextReview),
      await reviewCorrected({ ...nextMaterial, policySha256: 'c'.repeat(64) }, nextReview),
      await reviewCorrected({ ...nextMaterial, baselineSha: 'c'.repeat(40) }, nextReview),
      await reviewCorrected(nextMaterial, { ...nextReview, reviewId: '9110' }),
      await reviewCorrected(nextMaterial, { ...nextReview, recordedAt: '2026-11-24T11:59:00Z' }),
      await reviewCorrected(nextMaterial, { ...nextReview, actorId: 914 }),
      await reviewCorrected(nextMaterial, { ...nextReview, environmentId: 714 }),
      await reviewCorrected(nextMaterial, { ...nextReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerNext(resumedController, corrected, invalid));
    assert.equal(resumed.writes(), 0);
    const edgeReserved = structuredClone(verified); edgeReserved.revision++;
    edgeReserved.consents[0].checkpoints.push({ ...checkpoints.at(-1),
      stage: 'function:ai-handoff', status: 'PENDING', runId: '9600', fence: edgeReserved.revision,
      enteredAt: '2026-11-24T12:01:00.000Z', dispatchedAt: null, verifiedAt: null,
      intentId: hash('edge-intent'), expectedPostStateSha256: hash('edge-state') });
    const reserved = makeStore(edgeReserved);
    await assert.rejects(registerNext(issuerModule.createB2ReleaseConsentControl(reserved.store)));
    assert.equal(reserved.writes(), 0);
    const nextProof = await registerNext(resumedController);
    assert.equal(nextProof.materialSha256, nextIdentity.sha256);
    assert.equal(nextProof.predecessorMaterialSha256, proof.materialSha256);
    assert.equal(nextProof.predecessorReviewedSourceSha, proof.reviewedSourceSha);
    assert.equal(nextProof.migrationIntentId, proof.migrationIntentId);
    assert.equal(nextProof.migrationFence, proof.migrationFence);
    assert.equal(nextProof.migrationExpectedPostStateSha256, proof.migrationExpectedPostStateSha256);
    assert.equal(nextProof.migrationVerifiedAt, verified.consents[0].checkpoints.at(-1).verifiedAt);
    assert.equal(nextProof.approvalReference.evidence, next.bytes.toString('base64'));
    assert.equal(resumed.writes(), 1);
    const both = resumed.state();
    const { runtimeSuccessor, ...prior } = both.consents[0];
    assert.deepEqual(prior, verified.consents[0]);
    assert.deepEqual(runtimeSuccessor, nextProof);
    assert.equal(both.consents.length, 1);
    assert.deepEqual(await registerNext(resumedController), nextProof);
    assert.deepEqual(await resumedController.readRuntimeSuccessorReference(original.capability), nextProof);
    assert.deepEqual(await resumedController.verifyRuntimeSuccessor(original.capability, corrected.capability, next.capability), nextProof);
    assert.deepEqual(await resumedController.verifyRuntimeCorrection(original.capability, corrected.capability), proof);
    await assert.rejects(resumedController.verifyRuntimeSuccessor(original.capability, other.capability, next.capability));
    await assert.rejects(registerNext(resumedController, corrected, await reviewCorrected(
      { ...nextMaterial, reviewedSourceSha: 'f'.repeat(40) }, { ...nextReview, reviewId: '9114' })));
    await assert.rejects(resumedController.record(next.capability, next.bytes));
    assert.equal(resumed.writes(), 1);
    const thirdMaterial = { ...nextMaterial, reviewedSourceSha: 'f'.repeat(40),
      reviewedSourceTreeSha: 'a'.repeat(40), publicContractSha256: 'f'.repeat(64), runtimeClosureSha256: 'f'.repeat(64) };
    const thirdReview = { reviewId: '9115', recordedAt: '2026-11-26T11:32:00Z' };
    const third = await reviewCorrected(thirdMaterial, thirdReview);
    const thirdIdentity = issuerModule.computeB2ReleaseMaterialScope(thirdMaterial);
    const registerThird = (control, first = corrected, second = next, reviewed = third, evidence = reviewed.bytes) =>
      control.recordRuntimeReadbackSuccessor(original.capability, first.capability, second.capability, reviewed.capability, evidence);
    assert.equal(await resumedController.readRuntimeReadbackSuccessorReference(original.capability), null);
    await assert.rejects(registerThird(resumedController), 'third succession requires the stamped ai-handoff effect');
    const edgeReady = structuredClone(both); edgeReady.revision++;
    edgeReady.consents[0].checkpoints.push({ ...checkpoints.at(-1), stage: 'function:ai-handoff',
      status: 'PENDING', runId: '9601', fence: edgeReady.revision, enteredAt: '2026-11-25T12:00:00.000Z',
      dispatchedAt: null, verifiedAt: null, intentId: hash('edge-ready-intent'), expectedPostStateSha256: hash('edge-ready-state') });
    assert.equal(issuerModule.validateB2JournalTransition(both, edgeReady), true);
    const ready = makeStore(edgeReady);
    await assert.rejects(registerThird(issuerModule.createB2ReleaseConsentControl(ready.store)));
    assert.equal(ready.writes(), 0);
    const edgeDispatched = structuredClone(edgeReady); edgeDispatched.revision++;
    edgeDispatched.consents[0].checkpoints.at(-1).dispatchedAt = '2026-11-25T12:01:00.000Z';
    assert.equal(issuerModule.validateB2JournalTransition(edgeReady, edgeDispatched), true);
    const dispatch = edgeDispatched.consents[0].checkpoints.at(-1);
    const thirdStore = makeStore(edgeDispatched);
    const thirdController = issuerModule.createB2ReleaseConsentControl(thirdStore.store);
    await assert.rejects(thirdController.verifyRuntimeReadbackSuccessor(original.capability, corrected.capability, next.capability, third.capability));
    await assert.rejects(registerThird(thirdController, other));
    await assert.rejects(registerThird(thirdController, corrected, other));
    await assert.rejects(registerThird(thirdController, corrected, next, third, next.bytes));
    for (const invalid of [
      next, corrected,
      await reviewCorrected({ ...thirdMaterial, reviewedSourceSha: SHA }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, reviewedSourceSha: correctedMaterial.reviewedSourceSha }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, reviewedSourceTreeSha: nextMaterial.reviewedSourceTreeSha }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, runtimeClosureSha256: correctedMaterial.runtimeClosureSha256 }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, manifestSha256: 'c'.repeat(64) }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, policySha256: 'c'.repeat(64) }, thirdReview),
      await reviewCorrected({ ...thirdMaterial, baselineSha: 'c'.repeat(40) }, thirdReview),
      await reviewCorrected(thirdMaterial, { ...thirdReview, reviewId: '9113' }),
      await reviewCorrected(thirdMaterial, { ...thirdReview, recordedAt: '2026-11-25T12:00:00Z' }),
      await reviewCorrected(thirdMaterial, { ...thirdReview, actorId: 914 }),
      await reviewCorrected(thirdMaterial, { ...thirdReview, environmentId: 714 }),
      await reviewCorrected(thirdMaterial, { ...thirdReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerThird(thirdController, corrected, next, invalid));
    assert.equal(thirdStore.writes(), 0);
    const thirdProof = await registerThird(thirdController);
    assert.equal(thirdProof.materialSha256, thirdIdentity.sha256);
    assert.equal(thirdProof.predecessorMaterialSha256, nextProof.materialSha256);
    assert.equal(thirdProof.predecessorReviewedSourceSha, nextProof.reviewedSourceSha);
    assert.equal(thirdProof.migrationIntentId, proof.migrationIntentId);
    assert.equal(thirdProof.migrationFence, proof.migrationFence);
    assert.equal(thirdProof.migrationExpectedPostStateSha256, proof.migrationExpectedPostStateSha256);
    assert.equal(thirdProof.migrationVerifiedAt, nextProof.migrationVerifiedAt);
    assert.equal(thirdProof.functionStage, dispatch.stage);
    assert.equal(thirdProof.functionIntentId, dispatch.intentId);
    assert.equal(thirdProof.functionFence, dispatch.fence);
    assert.equal(thirdProof.functionExpectedPostStateSha256, dispatch.expectedPostStateSha256);
    assert.equal(thirdProof.functionDispatchedAt, dispatch.dispatchedAt);
    assert.equal(thirdProof.approvalReference.evidence, third.bytes.toString('base64'));
    const all = thirdStore.state();
    const { runtimeReadbackSuccessor, ...previous } = all.consents[0];
    assert.deepEqual(previous, edgeDispatched.consents[0]);
    assert.deepEqual(runtimeReadbackSuccessor, thirdProof);
    assert.equal(all.consents.length, 1);
    assert.deepEqual(await registerThird(thirdController), thirdProof);
    assert.deepEqual(await thirdController.readRuntimeReadbackSuccessorReference(original.capability), thirdProof);
    assert.deepEqual(await thirdController.verifyRuntimeReadbackSuccessor(original.capability, corrected.capability, next.capability, third.capability), thirdProof);
    await assert.rejects(thirdController.verifyRuntimeReadbackSuccessor(original.capability, other.capability, next.capability, third.capability));
    await assert.rejects(registerThird(thirdController, corrected, next, await reviewCorrected(
      { ...thirdMaterial, reviewedSourceSha: 'b'.repeat(40) }, { ...thirdReview, reviewId: '9116' })));
    await assert.rejects(thirdController.record(third.capability, third.bytes));
    assert.equal(thirdStore.writes(), 1);
    let observed = null;
    const recovering = issuerModule.createB2ReleaseConsentControl(thirdStore.store, {
      now: () => '2026-11-26T12:00:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return observed;
      },
    });
    const recover = () => recovering.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9602', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('stamped dispatch may not reserve again') },
    async () => assert.fail('stamped Edge dispatch may not launch again'));
    assert.equal((await recover()).status, 'PENDING');
    await assert.rejects(recovering.admit(original.capability, { stage: 'function:cleanup-stale-media-uploads',
      runId: '9603', runAttempt: 1, minimumValidityMs: 125_000, expectedPostStateSha256: hash('dependent-effect'), evidence: {} }));
    observed = { postStateSha256: hash('divergent-effect'), providerReceiptSha256: hash('edge-receipt') };
    await assert.rejects(recover());
    assert.equal(thirdStore.writes(), 1);
    observed = { ...observed, postStateSha256: dispatch.expectedPostStateSha256 };
    const reconciledEdge = await recover();
    assert.equal(reconciledEdge.status, 'VERIFIED');
    assert.equal(reconciledEdge.providerReceiptSha256, observed.providerReceiptSha256);
    assert.equal(reconciledEdge.intentId, dispatch.intentId);
    assert.equal(thirdStore.writes(), 2);
    assert.deepEqual(await recovering.verifyRuntimeReadbackSuccessor(original.capability,
      corrected.capability, next.capability, third.capability), thirdProof);
    const afterEdge = thirdStore.state();

    const adoptionMaterial = { ...thirdMaterial, reviewedSourceSha: 'b'.repeat(40),
      reviewedSourceTreeSha: 'c'.repeat(40), publicContractSha256: 'c'.repeat(64), runtimeClosureSha256: 'a'.repeat(64) };
    const adoptionReview = { reviewId: '9117', recordedAt: '2026-12-20T07:00:00Z' };
    const adoption = await reviewCorrected(adoptionMaterial, adoptionReview);
    const adoptionStore = makeStore(edgeDispatched);
    const adoptionController = issuerModule.createB2ReleaseConsentControl(adoptionStore.store);
    const registerAdoption = (control, reviewed = adoption, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.recordRuntimeReadbackSuccessor(original.capability, corrected.capability, next.capability,
        reviewed.capability, reviewed.bytes, adoptionSha256);
    const verifyAdoption = (control, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.verifyRuntimeReadbackSuccessor(original.capability, corrected.capability, next.capability,
        adoption.capability, adoptionSha256);
    await assert.rejects(registerAdoption(adoptionController, adoption, '0'.repeat(64)));
    await assert.rejects(registerAdoption(adoptionController, adoption, null));
    const prematureApproval = await reviewCorrected(adoptionMaterial,
      { ...adoptionReview, recordedAt: '2026-12-20T06:14:41Z' });
    await assert.rejects(registerAdoption(adoptionController, prematureApproval));
    await assert.rejects(registerAdoption(adoptionController, third));
    const lateDispatch = structuredClone(edgeDispatched);
    lateDispatch.consents[0].checkpoints.at(-1).dispatchedAt = B2_AI_HANDOFF_V42_ADOPTION.updatedAt;
    const lateStore = makeStore(lateDispatch);
    await assert.rejects(registerAdoption(issuerModule.createB2ReleaseConsentControl(lateStore.store)));
    assert.equal(lateStore.writes(), 0);
    assert.equal(adoptionStore.writes(), 0);
    const adoptionProof = await registerAdoption(adoptionController);
    assert.equal(adoptionProof.functionAdoptionSha256, B2_AI_HANDOFF_V42_ADOPTION_SHA256);
    assert.equal(adoptionProof.functionFence, dispatch.fence);
    assert.equal(adoptionProof.functionIntentId, dispatch.intentId);
    assert.equal(adoptionProof.functionExpectedPostStateSha256, dispatch.expectedPostStateSha256);
    const adopted = adoptionStore.state();
    const { runtimeReadbackSuccessor: adoptedReference, ...adoptedPrior } = adopted.consents[0];
    assert.deepEqual(adoptedPrior, edgeDispatched.consents[0]);
    assert.deepEqual(adoptedReference, adoptionProof);
    assert.equal(adopted.consents.length, 1);
    assert.deepEqual(await registerAdoption(adoptionController), adoptionProof);
    assert.deepEqual(await verifyAdoption(adoptionController), adoptionProof);
    await assert.rejects(verifyAdoption(adoptionController, '0'.repeat(64)));
    await assert.rejects(adoptionController.verifyRuntimeReadbackSuccessor(original.capability, corrected.capability,
      next.capability, adoption.capability));
    await assert.rejects(adoptionController.recordRuntimeReadbackSuccessor(original.capability, corrected.capability,
      next.capability, adoption.capability, adoption.bytes));
    await assert.rejects(thirdController.recordRuntimeReadbackSuccessor(original.capability, corrected.capability,
      next.capability, third.capability, third.bytes, B2_AI_HANDOFF_V42_ADOPTION_SHA256));
    assert.equal(adoptionStore.writes(), 1);

    const repairMaterial = { ...adoptionMaterial, reviewedSourceSha: 'c'.repeat(40),
      reviewedSourceTreeSha: 'd'.repeat(40), publicContractSha256: '9'.repeat(64), runtimeClosureSha256: '9'.repeat(64) };
    const repairReview = { reviewId: '9118', recordedAt: '2026-12-20T08:00:00Z' };
    const repair = await reviewCorrected(repairMaterial, repairReview);
    const repairStore = makeStore(adopted);
    const repairController = issuerModule.createB2ReleaseConsentControl(repairStore.store);
    const registerRepair = (control, prior = adoption, reviewed = repair,
      adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) => control.recordRuntimeReadbackRepair(
        original.capability, corrected.capability, next.capability, prior.capability,
        reviewed.capability, reviewed.bytes, adoptionSha256);
    const verifyRepair = (control, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.verifyRuntimeReadbackRepair(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, adoptionSha256);
    assert.equal(await repairController.readRuntimeReadbackRepairReference(original.capability), null);
    await assert.rejects(verifyRepair(repairController));
    await assert.rejects(registerRepair(thirdController, third));
    await assert.rejects(registerRepair(repairController, third));
    await assert.rejects(registerRepair(repairController, adoption, repair, null));
    await assert.rejects(registerRepair(repairController, adoption, repair, '0'.repeat(64)));
    for (const invalid of [
      adoption, third, next, corrected,
      await reviewCorrected({ ...repairMaterial, manifestSha256: 'c'.repeat(64) }, repairReview),
      await reviewCorrected({ ...repairMaterial, policySha256: 'c'.repeat(64) }, repairReview),
      await reviewCorrected({ ...repairMaterial, baselineSha: 'c'.repeat(40) }, repairReview),
      await reviewCorrected({ ...repairMaterial, reviewedSourceSha: nextMaterial.reviewedSourceSha }, repairReview),
      await reviewCorrected({ ...repairMaterial, runtimeClosureSha256: adoptionMaterial.runtimeClosureSha256 }, repairReview),
      await reviewCorrected(repairMaterial, { ...repairReview, recordedAt: '2026-12-20T07:00:00Z' }),
      await reviewCorrected(repairMaterial, { ...repairReview, actorId: 914 }),
      await reviewCorrected(repairMaterial, { ...repairReview, environmentId: 714 }),
      await reviewCorrected(repairMaterial, { ...repairReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerRepair(repairController, adoption, invalid));
    assert.equal(repairStore.writes(), 0);
    const repairProof = await registerRepair(repairController);
    assert.equal(repairProof.predecessorMaterialSha256, adoptionProof.materialSha256);
    assert.equal(repairProof.predecessorReviewedSourceSha, adoptionProof.reviewedSourceSha);
    for (const field of ['functionIntentId', 'functionFence', 'functionExpectedPostStateSha256',
      'functionDispatchedAt', 'functionAdoptionSha256', 'migrationIntentId', 'migrationFence',
      'migrationExpectedPostStateSha256', 'migrationVerifiedAt']) assert.equal(repairProof[field], adoptionProof[field]);
    const repaired = repairStore.state();
    const { runtimeReadbackRepair, ...beforeRepair } = repaired.consents[0];
    assert.deepEqual(beforeRepair, adopted.consents[0]);
    assert.deepEqual(runtimeReadbackRepair, repairProof);
    assert.equal(repaired.consents.length, 1);
    assert.deepEqual(await registerRepair(repairController), repairProof);
    assert.deepEqual(await verifyRepair(repairController), repairProof);
    assert.deepEqual(await repairController.readRuntimeReadbackRepairReference(original.capability), repairProof);
    assert.deepEqual(await verifyAdoption(repairController), adoptionProof);
    await assert.rejects(verifyRepair(repairController, '0'.repeat(64)));
    await assert.rejects(repairController.verifyRuntimeReadbackRepair(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability));
    await assert.rejects(registerRepair(repairController, adoption, await reviewCorrected(
      { ...repairMaterial, reviewedSourceSha: 'e'.repeat(40) }, { ...repairReview, reviewId: '9119' })));
    await assert.rejects(repairController.record(repair.capability, repair.bytes));
    assert.equal(repairStore.writes(), 1);

    const archiveRepairMaterial = { ...repairMaterial, reviewedSourceSha: 'e'.repeat(40),
      reviewedSourceTreeSha: 'f'.repeat(40), publicContractSha256: '8'.repeat(64), runtimeClosureSha256: '8'.repeat(64) };
    const archiveRepairReview = { reviewId: '9120', recordedAt: '2026-12-20T09:00:00Z' };
    const archiveRepair = await reviewCorrected(archiveRepairMaterial, archiveRepairReview);
    const archiveRepairStore = makeStore(repaired);
    const archiveRepairController = issuerModule.createB2ReleaseConsentControl(archiveRepairStore.store);
    const registerArchiveRepair = (control, prior = repair, reviewed = archiveRepair,
      adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) => control.recordRuntimeArchiveTransportRepair(
        original.capability, corrected.capability, next.capability, adoption.capability,
        prior.capability, reviewed.capability, reviewed.bytes, adoptionSha256);
    const verifyArchiveRepair = (control, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.verifyRuntimeArchiveTransportRepair(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, archiveRepair.capability, adoptionSha256);
    assert.equal(await archiveRepairController.readRuntimeArchiveTransportRepairReference(original.capability), null);
    await assert.rejects(verifyArchiveRepair(archiveRepairController));
    await assert.rejects(registerArchiveRepair(adoptionController));
    await assert.rejects(registerArchiveRepair(archiveRepairController, adoption));
    await assert.rejects(registerArchiveRepair(archiveRepairController, repair, archiveRepair, null));
    for (const invalid of [
      repair, adoption, next, corrected,
      await reviewCorrected({ ...archiveRepairMaterial, manifestSha256: 'c'.repeat(64) }, archiveRepairReview),
      await reviewCorrected({ ...archiveRepairMaterial, reviewedSourceSha: repairMaterial.reviewedSourceSha }, archiveRepairReview),
      await reviewCorrected(archiveRepairMaterial, { ...archiveRepairReview, recordedAt: '2026-12-20T08:00:00Z' }),
      await reviewCorrected(archiveRepairMaterial, { ...archiveRepairReview, actorId: 914 }),
      await reviewCorrected(archiveRepairMaterial, { ...archiveRepairReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerArchiveRepair(archiveRepairController, repair, invalid));
    assert.equal(archiveRepairStore.writes(), 0);
    const archiveRepairProof = await registerArchiveRepair(archiveRepairController);
    assert.equal(archiveRepairProof.predecessorMaterialSha256, repairProof.materialSha256);
    assert.equal(archiveRepairProof.predecessorReviewedSourceSha, repairProof.reviewedSourceSha);
    for (const field of ['functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt',
      'functionAdoptionSha256', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256', 'migrationVerifiedAt']) {
      assert.equal(archiveRepairProof[field], repairProof[field]);
    }
    const archiveRepaired = archiveRepairStore.state();
    const { runtimeArchiveTransportRepair, ...beforeArchiveRepair } = archiveRepaired.consents[0];
    assert.deepEqual(beforeArchiveRepair, repaired.consents[0]);
    assert.deepEqual(runtimeArchiveTransportRepair, archiveRepairProof);
    assert.equal(archiveRepaired.consents.length, 1);
    assert.deepEqual(await registerArchiveRepair(archiveRepairController), archiveRepairProof);
    assert.deepEqual(await verifyArchiveRepair(archiveRepairController), archiveRepairProof);
    assert.deepEqual(await archiveRepairController.readRuntimeArchiveTransportRepairReference(original.capability), archiveRepairProof);
    assert.deepEqual(await verifyRepair(archiveRepairController), repairProof);
    await assert.rejects(verifyArchiveRepair(archiveRepairController, '0'.repeat(64)));
    await assert.rejects(archiveRepairController.verifyRuntimeArchiveTransportRepair(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability, archiveRepair.capability));
    await assert.rejects(registerArchiveRepair(archiveRepairController, repair, await reviewCorrected(
      { ...archiveRepairMaterial, reviewedSourceSha: 'a'.repeat(40) }, { ...archiveRepairReview, reviewId: '9121' })));
    await assert.rejects(archiveRepairController.record(archiveRepair.capability, archiveRepair.bytes));
    assert.equal(archiveRepairStore.writes(), 1);

    const encodingMaterial = { ...archiveRepairMaterial, reviewedSourceSha: '7'.repeat(40),
      reviewedSourceTreeSha: '6'.repeat(40), publicContractSha256: '3'.repeat(64), runtimeClosureSha256: '6'.repeat(64) };
    const encodingReview = { reviewId: '9122', recordedAt: '2026-12-20T10:00:00Z' };
    const encoding = await reviewCorrected(encodingMaterial, encodingReview);
    const encodingStore = makeStore(archiveRepaired);
    const encodingController = issuerModule.createB2ReleaseConsentControl(encodingStore.store);
    const registerEncoding = (control, prior = archiveRepair, reviewed = encoding,
      adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) => control.recordRuntimeArchiveEncodingRepair(
        original.capability, corrected.capability, next.capability, adoption.capability, repair.capability,
        prior.capability, reviewed.capability, reviewed.bytes, adoptionSha256);
    const verifyEncoding = (control, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.verifyRuntimeArchiveEncodingRepair(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, archiveRepair.capability, encoding.capability, adoptionSha256);
    assert.equal(await encodingController.readRuntimeArchiveEncodingRepairReference(original.capability), null);
    await assert.rejects(verifyEncoding(encodingController));
    await assert.rejects(registerEncoding(repairController));
    await assert.rejects(registerEncoding(encodingController, repair));
    await assert.rejects(registerEncoding(encodingController, archiveRepair, encoding, null));
    for (const invalid of [
      archiveRepair, repair, adoption, next, corrected,
      await reviewCorrected({ ...encodingMaterial, manifestSha256: 'c'.repeat(64) }, encodingReview),
      await reviewCorrected({ ...encodingMaterial, reviewedSourceSha: repairMaterial.reviewedSourceSha }, encodingReview),
      await reviewCorrected(encodingMaterial, { ...encodingReview, recordedAt: '2026-12-20T09:00:00Z' }),
      await reviewCorrected(encodingMaterial, { ...encodingReview, actorId: 914 }),
      await reviewCorrected(encodingMaterial, { ...encodingReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerEncoding(encodingController, archiveRepair, invalid));
    assert.equal(encodingStore.writes(), 0);
    const encodingProof = await registerEncoding(encodingController);
    assert.equal(encodingProof.predecessorMaterialSha256, archiveRepairProof.materialSha256);
    assert.equal(encodingProof.predecessorReviewedSourceSha, archiveRepairProof.reviewedSourceSha);
    for (const field of ['functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt',
      'functionAdoptionSha256', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256', 'migrationVerifiedAt']) {
      assert.equal(encodingProof[field], archiveRepairProof[field]);
    }
    const encodingRepaired = encodingStore.state();
    const { runtimeArchiveEncodingRepair, ...beforeEncodingRepair } = encodingRepaired.consents[0];
    assert.deepEqual(beforeEncodingRepair, archiveRepaired.consents[0]);
    assert.deepEqual(runtimeArchiveEncodingRepair, encodingProof);
    assert.equal(encodingRepaired.consents.length, 1);
    assert.deepEqual(await registerEncoding(encodingController), encodingProof);
    assert.deepEqual(await verifyEncoding(encodingController), encodingProof);
    assert.deepEqual(await encodingController.readRuntimeArchiveEncodingRepairReference(original.capability), encodingProof);
    assert.deepEqual(await verifyArchiveRepair(encodingController), archiveRepairProof);
    await assert.rejects(verifyEncoding(encodingController, '0'.repeat(64)));
    await assert.rejects(encodingController.verifyRuntimeArchiveEncodingRepair(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability, archiveRepair.capability, encoding.capability));
    await assert.rejects(registerEncoding(encodingController, archiveRepair, await reviewCorrected(
      { ...encodingMaterial, reviewedSourceSha: 'a'.repeat(40) }, { ...encodingReview, reviewId: '9123' })));
    await assert.rejects(encodingController.record(encoding.capability, encoding.bytes));
    assert.equal(encodingStore.writes(), 1);

    const providerProofMaterial = { ...encodingMaterial, reviewedSourceSha: '6'.repeat(40),
      reviewedSourceTreeSha: '5'.repeat(40), publicContractSha256: '1'.repeat(64), runtimeClosureSha256: '1'.repeat(64) };
    const providerReview = { reviewId: '9124', recordedAt: '2026-12-20T11:00:00Z' };
    const providerProof = await reviewCorrected(providerProofMaterial, providerReview);
    const providerStore = makeStore(encodingRepaired);
    const providerController = issuerModule.createB2ReleaseConsentControl(providerStore.store);
    const registerProviderProof = (control, prior = encoding, reviewed = providerProof,
      adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) => control.recordRuntimeProviderArchiveProof(
        original.capability, corrected.capability, next.capability, adoption.capability, repair.capability,
        archiveRepair.capability, prior.capability, reviewed.capability, reviewed.bytes, adoptionSha256);
    const verifyProviderProof = (control, adoptionSha256 = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.verifyRuntimeProviderArchiveProof(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, archiveRepair.capability, encoding.capability,
        providerProof.capability, adoptionSha256);
    assert.equal(await providerController.readRuntimeProviderArchiveProofReference(original.capability), null);
    await assert.rejects(verifyProviderProof(providerController));
    await assert.rejects(registerProviderProof(archiveRepairController));
    await assert.rejects(registerProviderProof(providerController, archiveRepair));
    await assert.rejects(registerProviderProof(providerController, encoding, providerProof, null));
    for (const invalid of [
      encoding, archiveRepair, repair, adoption, next, corrected,
      await reviewCorrected({ ...providerProofMaterial, manifestSha256: 'c'.repeat(64) }, providerReview),
      await reviewCorrected({ ...providerProofMaterial, reviewedSourceSha: repairMaterial.reviewedSourceSha }, providerReview),
      await reviewCorrected(providerProofMaterial, { ...providerReview, recordedAt: '2026-12-20T10:00:00Z' }),
      await reviewCorrected(providerProofMaterial, { ...providerReview, actorId: 914 }),
      await reviewCorrected(providerProofMaterial, { ...providerReview, keyPair: generateKeyPairSync('ed25519') }),
    ]) await assert.rejects(registerProviderProof(providerController, encoding, invalid));
    assert.equal(providerStore.writes(), 0);
    const providerReference = await registerProviderProof(providerController);
    assert.equal(providerReference.predecessorMaterialSha256, encodingProof.materialSha256);
    assert.equal(providerReference.predecessorReviewedSourceSha, encodingProof.reviewedSourceSha);
    for (const field of ['functionIntentId', 'functionFence', 'functionExpectedPostStateSha256', 'functionDispatchedAt',
      'functionAdoptionSha256', 'migrationIntentId', 'migrationFence', 'migrationExpectedPostStateSha256', 'migrationVerifiedAt']) {
      assert.equal(providerReference[field], encodingProof[field]);
    }
    const providerRecorded = providerStore.state();
    const { runtimeProviderArchiveProof, ...beforeProviderProof } = providerRecorded.consents[0];
    assert.deepEqual(beforeProviderProof, encodingRepaired.consents[0]);
    assert.deepEqual(runtimeProviderArchiveProof, providerReference);
    assert.equal(providerRecorded.consents.length, 1);
    assert.deepEqual(await registerProviderProof(providerController), providerReference);
    assert.deepEqual(await verifyProviderProof(providerController), providerReference);
    assert.deepEqual(await providerController.readRuntimeProviderArchiveProofReference(original.capability), providerReference);
    assert.deepEqual(await verifyEncoding(providerController), encodingProof);
    await assert.rejects(verifyProviderProof(providerController, '0'.repeat(64)));
    await assert.rejects(providerController.verifyRuntimeProviderArchiveProof(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability, archiveRepair.capability, encoding.capability, providerProof.capability));
    await assert.rejects(registerProviderProof(providerController, encoding, await reviewCorrected(
      { ...providerProofMaterial, reviewedSourceSha: 'a'.repeat(40) }, { ...providerReview, reviewId: '9125' })));
    await assert.rejects(providerController.record(providerProof.capability, providerProof.bytes));
    assert.equal(providerStore.writes(), 1);
    const providerRecovery = issuerModule.createB2ReleaseConsentControl(providerStore.store, {
      now: () => '2026-12-20T11:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return { postStateSha256: dispatch.expectedPostStateSha256, providerReceiptSha256: hash('provider-proof-receipt') };
      },
    });
    const providerEffect = await providerRecovery.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9608', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('provider proof of stamped stage may not reserve again') },
    async () => assert.fail('provider proof of stamped stage may not redeploy'));
    assert.equal(providerEffect.status, 'VERIFIED');
    assert.deepEqual(await verifyProviderProof(providerRecovery), providerReference);

    const postcheckInitial = providerStore.state();
    const remaining = ['function:cleanup-stale-media-uploads', 'function:content-safety-scan', 'function:create-media-upload',
      'function:finalize-media-upload', 'function:get-media-url', 'function:process-scheduled-publications',
      'function:video-semantic-index', 'postcheck'];
    for (const [index, stage] of remaining.entries()) {
      const enteredAt = Date.parse('2026-12-20T11:02:00Z') + index * 60_000;
      const stamp = seconds => new Date(enteredAt + seconds * 1000).toISOString();
      const pending = stage === 'postcheck';
      postcheckInitial.consents[0].checkpoints.push({ stage, fence: ++postcheckInitial.revision,
        status: pending ? 'PENDING' : 'VERIFIED', runId: String(9700 + index), runAttempt: 1,
        enteredAt: stamp(0), dispatchedAt: stamp(1), verifiedAt: pending ? null : stamp(2),
        intentId: hash('intent:' + stage), evidenceSha256: hash('evidence:' + stage),
        expectedPostStateSha256: hash('expected:' + stage),
        ...(pending ? {} : { providerReceiptSha256: hash('receipt:' + stage) }) });
    }
    const postcheck = postcheckInitial.consents[0].checkpoints.at(-1);
    const postcheckMaterial = { ...providerProofMaterial, reviewedSourceSha: '0'.repeat(40),
      reviewedSourceTreeSha: '0'.repeat(40), publicContractSha256: '0'.repeat(64), runtimeClosureSha256: '0'.repeat(64) };
    const postcheckReview = { reviewId: '9126', recordedAt: '2026-12-20T12:00:00Z' };
    const postcheckApproval = await reviewCorrected(postcheckMaterial, postcheckReview);
    const postcheckStore = makeStore(postcheckInitial);
    const postcheckControl = issuerModule.createB2ReleaseConsentControl(postcheckStore.store, {
      now: () => '2026-12-20T12:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, postcheck.intentId);
        assert.equal(intent.fence, postcheck.fence);
        return { postStateSha256: postcheck.expectedPostStateSha256, providerReceiptSha256: hash('verified-postcheck') };
      },
    });
    const recordPostcheck = (control, approval = postcheckApproval, adoptionHash = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.recordRuntimePostcheckRpcRepair(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, archiveRepair.capability, encoding.capability, providerProof.capability,
        approval.capability, approval.bytes, adoptionHash);
    const verifyPostcheck = control => control.verifyRuntimePostcheckRpcRepair(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability, archiveRepair.capability, encoding.capability,
      providerProof.capability, postcheckApproval.capability, B2_AI_HANDOFF_V42_ADOPTION_SHA256);
    assert.equal(await postcheckControl.readRuntimePostcheckRpcRepairReference(original.capability), null);
    await assert.rejects(recordPostcheck(providerRecovery));
    await assert.rejects(verifyPostcheck(postcheckControl));
    await assert.rejects(recordPostcheck(postcheckControl, providerProof));
    await assert.rejects(recordPostcheck(postcheckControl, postcheckApproval, '0'.repeat(64)));
    await assert.rejects(recordPostcheck(postcheckControl, await reviewCorrected(postcheckMaterial,
      { ...postcheckReview, recordedAt: '2026-12-20T11:02:00Z' })));
    assert.equal(postcheckStore.writes(), 0);
    const postcheckReference = await recordPostcheck(postcheckControl);
    assert.equal(postcheckReference.predecessorMaterialSha256, providerReference.materialSha256);
    assert.equal(postcheckReference.functionAdoptionSha256, providerReference.functionAdoptionSha256);
    assert.equal(postcheckReference.postcheckIntentId, postcheck.intentId);
    assert.equal(postcheckReference.postcheckFence, postcheck.fence);
    assert.equal(postcheckReference.postcheckExpectedPostStateSha256, postcheck.expectedPostStateSha256);
    assert.equal(postcheckReference.postcheckDispatchedAt, postcheck.dispatchedAt);
    assert.deepEqual(postcheckStore.state().consents[0].checkpoints, postcheckInitial.consents[0].checkpoints);
    assert.deepEqual(await recordPostcheck(postcheckControl), postcheckReference);
    assert.deepEqual(await verifyPostcheck(postcheckControl), postcheckReference);
    await assert.rejects(postcheckControl.record(postcheckApproval.capability, postcheckApproval.bytes));
    const verifiedPostcheck = await postcheckControl.executeStage(original.capability, {
      stage: 'postcheck', runId: '9909', runAttempt: 1, minimumValidityMs: 30_000,
      expectedPostStateSha256: postcheck.expectedPostStateSha256,
    }, { current: async () => assert.fail('stamped postcheck cannot be readmitted') },
    () => assert.fail('stamped postcheck cannot redispatch'));
    assert.equal(verifiedPostcheck.status, 'VERIFIED');
    assert.equal(verifiedPostcheck.intentId, postcheck.intentId);
    assert.equal(verifiedPostcheck.fence, postcheck.fence);
    assert.deepEqual(await verifyPostcheck(postcheckControl), postcheckReference);
    assert.equal(postcheckStore.writes(), 2);
    const latePostcheck = postcheckStore.state();
    delete latePostcheck.consents[0].runtimePostcheckRpcRepair;
    const latePostcheckStore = makeStore(latePostcheck);
    await assert.rejects(recordPostcheck(issuerModule.createB2ReleaseConsentControl(latePostcheckStore.store)));
    assert.equal(latePostcheckStore.writes(), 0);

    const baselineMaterial = { ...postcheckMaterial, reviewedSourceSha: '12'.repeat(20),
      reviewedSourceTreeSha: '34'.repeat(20), publicContractSha256: '12'.repeat(32), runtimeClosureSha256: '34'.repeat(32) };
    const baselineReview = { reviewId: '9127', recordedAt: '2026-12-20T13:00:00Z' };
    const baselineApproval = await reviewCorrected(baselineMaterial, baselineReview);
    const baselineInitial = postcheckStore.state();
    const baselineStore = makeStore(baselineInitial);
    const baselineControl = issuerModule.createB2ReleaseConsentControl(baselineStore.store);
    const recordBaseline = (control, approval = baselineApproval, adoptionHash = B2_AI_HANDOFF_V42_ADOPTION_SHA256) =>
      control.recordRuntimeBaselineProviderRepair(original.capability, corrected.capability, next.capability,
        adoption.capability, repair.capability, archiveRepair.capability, encoding.capability, providerProof.capability,
        postcheckApproval.capability, approval.capability, approval.bytes, adoptionHash);
    const verifyBaseline = control => control.verifyRuntimeBaselineProviderRepair(original.capability, corrected.capability,
      next.capability, adoption.capability, repair.capability, archiveRepair.capability, encoding.capability,
      providerProof.capability, postcheckApproval.capability, baselineApproval.capability, B2_AI_HANDOFF_V42_ADOPTION_SHA256);
    assert.equal(await baselineControl.readRuntimeBaselineProviderRepairReference(original.capability), null);
    await assert.rejects(verifyBaseline(baselineControl));
    await assert.rejects(recordBaseline(issuerModule.createB2ReleaseConsentControl(makeStore(postcheckInitial).store)));
    await assert.rejects(recordBaseline(baselineControl, postcheckApproval));
    await assert.rejects(recordBaseline(baselineControl, baselineApproval, '0'.repeat(64)));
    await assert.rejects(recordBaseline(baselineControl, await reviewCorrected(baselineMaterial,
      { ...baselineReview, recordedAt: '2026-12-20T12:00:01Z' })));
    await assert.rejects(recordBaseline(baselineControl, await reviewCorrected(
      { ...baselineMaterial, manifestSha256: 'c'.repeat(64) }, baselineReview)));
    const reservedBaseline = structuredClone(baselineInitial);
    reservedBaseline.consents[0].checkpoints.push({ stage: 'baseline', fence: ++reservedBaseline.revision,
      status: 'PENDING', runId: '9910', runAttempt: 1, enteredAt: '2026-12-20T12:02:00.000Z',
      dispatchedAt: null, verifiedAt: null, intentId: hash('intent:baseline'),
      evidenceSha256: hash('evidence:baseline'), expectedPostStateSha256: hash('expected:baseline') });
    const reservedBaselineStore = makeStore(reservedBaseline);
    await assert.rejects(recordBaseline(issuerModule.createB2ReleaseConsentControl(reservedBaselineStore.store)));
    assert.equal(reservedBaselineStore.writes(), 0);
    assert.equal(baselineStore.writes(), 0);
    const baselineReference = await recordBaseline(baselineControl);
    assert.equal(baselineReference.predecessorMaterialSha256, postcheckReference.materialSha256);
    assert.equal(baselineReference.postcheckVerifiedAt, verifiedPostcheck.verifiedAt);
    assert.equal(baselineReference.postcheckProviderReceiptSha256, verifiedPostcheck.providerReceiptSha256);
    assert.equal(baselineReference.postcheckIntentId, verifiedPostcheck.intentId);
    const { runtimeBaselineProviderRepair, ...preservedBaseline } = baselineStore.state().consents[0];
    assert.deepEqual(runtimeBaselineProviderRepair, baselineReference);
    assert.deepEqual(preservedBaseline, baselineInitial.consents[0]);
    assert.deepEqual(await recordBaseline(baselineControl), baselineReference);
    assert.deepEqual(await verifyBaseline(baselineControl), baselineReference);
    assert.deepEqual(await baselineControl.readRuntimeBaselineProviderRepairReference(original.capability), baselineReference);
    await assert.rejects(baselineControl.record(baselineApproval.capability, baselineApproval.bytes));
    assert.equal(baselineStore.writes(), 1);

    const providerLate = providerStore.state();
    delete providerLate.consents[0].runtimeProviderArchiveProof;
    const providerLateStore = makeStore(providerLate);
    await assert.rejects(registerProviderProof(issuerModule.createB2ReleaseConsentControl(providerLateStore.store)));
    assert.equal(providerLateStore.writes(), 0);
    const revokedProviderProof = signAndRestore(revoke, materialInput, runId, 'revoke');
    const closedProvider = await providerRecovery.record(revokedProviderProof.capability, revokedProviderProof.bytes);
    assert.equal(closedProvider.status, 'REVOKED');
    assert.deepEqual(closedProvider.runtimeProviderArchiveProof, providerReference);
    assert.deepEqual(closedProvider.runtimeArchiveEncodingRepair, encodingProof);
    assert.deepEqual(await verifyProviderProof(providerRecovery), providerReference);
    await assert.rejects(registerProviderProof(providerRecovery));
    await assert.rejects(providerRecovery.record(providerProof.capability, providerProof.bytes));
    assert.equal(providerStore.writes(), 3);

    const encodingRecovery = issuerModule.createB2ReleaseConsentControl(encodingStore.store, {
      now: () => '2026-12-20T10:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return { postStateSha256: dispatch.expectedPostStateSha256, providerReceiptSha256: hash('encoding-repair-receipt') };
      },
    });
    const encodingEffect = await encodingRecovery.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9607', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('encoding repair of stamped stage may not reserve again') },
    async () => assert.fail('encoding repair of stamped stage may not redeploy'));
    assert.equal(encodingEffect.status, 'VERIFIED');
    assert.deepEqual(await verifyEncoding(encodingRecovery), encodingProof);
    const encodingLate = encodingStore.state();
    delete encodingLate.consents[0].runtimeArchiveEncodingRepair;
    const encodingLateStore = makeStore(encodingLate);
    await assert.rejects(registerEncoding(issuerModule.createB2ReleaseConsentControl(encodingLateStore.store)));
    assert.equal(encodingLateStore.writes(), 0);
    const revokedEncodingRepair = signAndRestore(revoke, materialInput, runId, 'revoke');
    const closedEncoding = await encodingRecovery.record(revokedEncodingRepair.capability, revokedEncodingRepair.bytes);
    assert.equal(closedEncoding.status, 'REVOKED');
    assert.deepEqual(closedEncoding.runtimeArchiveEncodingRepair, encodingProof);
    assert.deepEqual(closedEncoding.runtimeArchiveTransportRepair, archiveRepairProof);
    assert.deepEqual(await verifyEncoding(encodingRecovery), encodingProof);
    await assert.rejects(registerEncoding(encodingRecovery));
    await assert.rejects(encodingRecovery.record(encoding.capability, encoding.bytes));
    assert.equal(encodingStore.writes(), 3);

    const archiveRecovery = issuerModule.createB2ReleaseConsentControl(archiveRepairStore.store, {
      now: () => '2026-12-20T09:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return { postStateSha256: dispatch.expectedPostStateSha256, providerReceiptSha256: hash('archive-repair-receipt') };
      },
    });
    const archiveEffect = await archiveRecovery.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9606', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('archive repair of stamped stage may not reserve again') },
    async () => assert.fail('archive repair of stamped stage may not redeploy'));
    assert.equal(archiveEffect.status, 'VERIFIED');
    assert.deepEqual(await verifyArchiveRepair(archiveRecovery), archiveRepairProof);
    const archiveLate = archiveRepairStore.state();
    delete archiveLate.consents[0].runtimeArchiveTransportRepair;
    const archiveLateStore = makeStore(archiveLate);
    await assert.rejects(registerArchiveRepair(issuerModule.createB2ReleaseConsentControl(archiveLateStore.store)));
    assert.equal(archiveLateStore.writes(), 0);
    const revokedArchiveRepair = signAndRestore(revoke, materialInput, runId, 'revoke');
    const closedArchive = await archiveRecovery.record(revokedArchiveRepair.capability, revokedArchiveRepair.bytes);
    assert.equal(closedArchive.status, 'REVOKED');
    assert.deepEqual(closedArchive.runtimeArchiveTransportRepair, archiveRepairProof);
    assert.deepEqual(closedArchive.runtimeReadbackRepair, repairProof);
    assert.deepEqual(await verifyArchiveRepair(archiveRecovery), archiveRepairProof);
    await assert.rejects(registerArchiveRepair(archiveRecovery));
    await assert.rejects(archiveRecovery.record(archiveRepair.capability, archiveRepair.bytes));
    assert.equal(archiveRepairStore.writes(), 3);

    const repairRecovery = issuerModule.createB2ReleaseConsentControl(repairStore.store, {
      now: () => '2026-12-20T08:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return { postStateSha256: dispatch.expectedPostStateSha256, providerReceiptSha256: hash('repair-provider-receipt') };
      },
    });
    const repairedEffect = await repairRecovery.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9605', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('repair of stamped stage may not reserve again') },
    async () => assert.fail('repair of stamped stage may not invoke deploy'));
    assert.equal(repairedEffect.status, 'VERIFIED');
    assert.deepEqual(await verifyRepair(repairRecovery), repairProof);
    const noRepairAfterVerified = repairStore.state();
    delete noRepairAfterVerified.consents[0].runtimeReadbackRepair;
    const noLateRepair = makeStore(noRepairAfterVerified);
    await assert.rejects(registerRepair(issuerModule.createB2ReleaseConsentControl(noLateRepair.store)));
    assert.equal(noLateRepair.writes(), 0);
    const revokedRepair = signAndRestore(revoke, materialInput, runId, 'revoke');
    const closedRepair = await repairRecovery.record(revokedRepair.capability, revokedRepair.bytes);
    assert.equal(closedRepair.status, 'REVOKED');
    assert.deepEqual(closedRepair.runtimeReadbackRepair, repairProof);
    assert.deepEqual(closedRepair.runtimeReadbackSuccessor, adoptionProof);
    assert.deepEqual(await verifyRepair(repairRecovery), repairProof);
    await assert.rejects(registerRepair(repairRecovery));
    await assert.rejects(repairRecovery.record(repair.capability, repair.bytes));
    assert.equal(repairStore.writes(), 3);

    const adoptionRecovery = issuerModule.createB2ReleaseConsentControl(adoptionStore.store, {
      now: () => '2026-12-20T07:01:00.000Z',
      verifyEffect: async intent => {
        assert.equal(intent.intentId, dispatch.intentId);
        assert.equal(intent.fence, dispatch.fence);
        return { postStateSha256: dispatch.expectedPostStateSha256, providerReceiptSha256: hash('adopted-provider-receipt') };
      },
    });
    const adoptedEffect = await adoptionRecovery.executeFunctionStage(original.capability, {
      stage: dispatch.stage, runId: '9604', runAttempt: 1, minimumValidityMs: 125_000,
      expectedPostStateSha256: dispatch.expectedPostStateSha256,
    }, { current: async () => assert.fail('adoption of stamped stage may not reserve again') },
    async () => assert.fail('adoption of stamped stage may not invoke deploy'));
    assert.equal(adoptedEffect.status, 'VERIFIED');
    assert.deepEqual(await verifyAdoption(adoptionRecovery), adoptionProof);
    await assert.rejects(adoptionRecovery.record(adoption.capability, adoption.bytes));
    const revokedAdoption = signAndRestore(revoke, materialInput, runId, 'revoke');
    const closedAdoption = await adoptionRecovery.record(revokedAdoption.capability, revokedAdoption.bytes);
    assert.equal(closedAdoption.status, 'REVOKED');
    assert.deepEqual(closedAdoption.runtimeReadbackSuccessor, adoptionProof);
    assert.deepEqual(await verifyAdoption(adoptionRecovery), adoptionProof);
    await assert.rejects(registerAdoption(adoptionRecovery));
    await assert.rejects(adoptionRecovery.record(adoption.capability, adoption.bytes));
    assert.equal(adoptionStore.writes(), 3);

    const alreadyVerified = structuredClone(afterEdge); delete alreadyVerified.consents[0].runtimeReadbackSuccessor;
    const noLateRegistration = makeStore(alreadyVerified);
    await assert.rejects(registerThird(issuerModule.createB2ReleaseConsentControl(noLateRegistration.store)));
    assert.equal(noLateRegistration.writes(), 0);
    const completed = structuredClone(afterEdge);
    for (const stage of ['function:cleanup-stale-media-uploads', 'function:content-safety-scan',
      'function:create-media-upload', 'function:finalize-media-upload', 'function:get-media-url',
      'function:process-scheduled-publications', 'function:video-semantic-index', 'postcheck', 'baseline', 'final-plan']) {
      completed.revision++;
      completed.consents[0].checkpoints.push({ ...dispatch, stage, status: 'VERIFIED', fence: completed.revision,
        runId: String(9700 + completed.revision), enteredAt: '2026-11-26T12:00:00.000Z',
        dispatchedAt: '2026-11-26T12:00:00.000Z', verifiedAt: '2026-11-26T12:00:00.000Z',
        intentId: hash('completed-' + stage), expectedPostStateSha256: hash('completed-state-' + stage),
        providerReceiptSha256: hash('completed-receipt-' + stage) });
    }
    completed.consents[0].status = 'COMPLETED';
    const completedStore = makeStore(completed);
    const completedController = issuerModule.createB2ReleaseConsentControl(completedStore.store);
    assert.deepEqual(await completedController.verifyRuntimeReadbackSuccessor(original.capability,
      corrected.capability, next.capability, third.capability), thirdProof);
    await assert.rejects(registerThird(completedController));
    await assert.rejects(completedController.record(third.capability, third.bytes));
    assert.equal(completedStore.writes(), 0);
    const revocation = signAndRestore(revoke, materialInput, runId, 'revoke');
    for (const initial of [successor, verified, both, all, afterEdge]) {
      const isolated = makeStore(initial);
      const closedController = issuerModule.createB2ReleaseConsentControl(isolated.store);
      const revoked = await closedController.record(revocation.capability, revocation.bytes);
      assert.equal(revoked.status, 'REVOKED');
      assert.deepEqual(revoked.runtimeCorrection, proof);
      assert.deepEqual(revoked.runtimeSuccessor, initial.consents[0].runtimeSuccessor);
      assert.deepEqual(revoked.runtimeReadbackSuccessor, initial.consents[0].runtimeReadbackSuccessor);
      assert.deepEqual(revoked.checkpoints, initial.consents[0].checkpoints);
      assert.equal(isolated.writes(), 1);
      await assert.rejects(closedController.readActive(original.capability));
      await assert.rejects(closedController.recordRuntimeCorrection(original.capability, corrected.capability, corrected.bytes));
      await assert.rejects(closedController.record(corrected.capability, corrected.bytes));
      assert.deepEqual(await closedController.verifyRuntimeCorrection(original.capability, corrected.capability), proof,
        'revocation preserves authenticated runtime evidence for read-only reconciliation');
      await assert.rejects(registerNext(closedController));
      if (initial.consents[0].runtimeSuccessor) {
        await assert.rejects(closedController.record(next.capability, next.bytes));
        assert.deepEqual(await closedController.verifyRuntimeSuccessor(original.capability, corrected.capability, next.capability),
          nextProof);
      }
      await assert.rejects(registerThird(closedController));
      if (initial.consents[0].runtimeReadbackSuccessor) {
        await assert.rejects(closedController.record(third.capability, third.bytes));
        assert.deepEqual(await closedController.verifyRuntimeReadbackSuccessor(original.capability, corrected.capability,
          next.capability, third.capability), thirdProof);
      }
    }
  });
  const genesis = Buffer.from('{"consents":[],"revision":0,"schemaVersion":2}\n');
  let head = { etag: `"${'f'.repeat(32)}"`, bytes: genesis, sha256: hash(genesis) };
  let writes = 0;
  let afterWrite = () => {};
  let delayNextWrite = false;
  let delayedWrite;
  function writeHead(etag, bytes) {
    if (etag !== (head?.etag ?? null)) return null;
    writes += 1;
    head = { etag: `"${String(writes).padStart(32, '0')}"`, bytes: Buffer.from(bytes), sha256: hash(bytes) };
    afterWrite();
    return head;
  }
  const adapter = {
    readHead: async () => head,
    compareAndSwap: async (etag, bytes) => {
      if (delayNextWrite) {
        delayNextWrite = false;
        delayedWrite = () => writeHead(etag, bytes);
        throw new Error('timed out before the provider evaluated its precondition');
      }
      return writeHead(etag, bytes);
    },
  };
  const control = issuerModule.createB2ReleaseConsentControl(adapter);
  await assert.rejects(control.readActive(authenticated));
  await control.record(authenticated);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-26T11:32:00Z') });
  const restartedControl = issuerModule.createB2ReleaseConsentControl(adapter);
  await assert.rejects(restartedControl.readActive(releaseId));
  const reference = await restartedControl.readApprovalReference(materialInput);
  assert.deepEqual(reference, { runId, environmentId: '713', decision: 'approve' });
  const reauthenticated = await observer().authenticatePersistentOwnerDecision({ materialInput, ...reference });
  assert.equal((await restartedControl.readActive(reauthenticated)).releaseId, releaseId);
  await restartedControl.record(authenticated);
  assert.equal(writes, 1, 'same authenticated review is registered once');

  const captures = createB2ReleaseEvidenceRenewal({ releaseId, approvedSha: SHA, approvedTreeSha: TREE,
    repository: REPOSITORY, token: 'synthetic',
    backupPolicy: { required_status: 'COMPLETED', require_physical: true, max_age_seconds: 86_400 },
    fetchImpl: async (url, init) => {
      const secretDigest = 'c'.repeat(64);
      if (url.pathname.endsWith('/database/backups')) return jsonResponse({ backups: [{ id: 'fixture',
        inserted_at: new Date(Date.now() - 60_000).toISOString(), status: 'COMPLETED', is_physical_backup: true }] });
      if (url.pathname.endsWith('/secrets')) return jsonResponse([{ name: 'CALL_DISPATCH_SECRET', value: secretDigest }]);
      assert.ok(url.pathname.endsWith('/database/query'));
      const nonce = Buffer.from(JSON.parse(init.body).parameters[0], 'hex');
      return new Response(JSON.stringify([{ snapshot: { schema_version: 1, complete: true,
        hmac_tag: createHmac('sha256', Buffer.from(secretDigest, 'hex')).update(nonce).digest('hex') } }]),
      { status: 201, headers: { 'content-type': 'application/json' } });
    },
  });
  const evidence = await captures.current(10_000);
  const artifactStore = new Map();
  let savedHead = { etag: `"${'0'.repeat(32)}"`, bytes: genesis, sha256: hash(genesis) };
  let savedRevision = 0;
  const persistentStore = {
    readHead: async () => savedHead,
    compareAndSwap: async (etag, bytes) => {
      if (etag !== savedHead.etag) return null;
      savedHead = { etag: `"${String(++savedRevision).padStart(32, '0')}"`, bytes: Buffer.from(bytes), sha256: hash(bytes) };
      return savedHead;
    },
  };
  await issuerModule.createB2ReleaseConsentControl(persistentStore).record(reauthenticated);
  const durablePlan = Object.freeze({ pending_files: ['supabase/migrations/20261108061946_b2.sql'] });
  let planCaptures = 0;
  let archiveWrites = 0;
  const absentArchive = createR2B2CheckpointArchive({
    accountId: 'a'.repeat(32), bucket: 'synthetic-authority', accessKeyId: 'fixture', secretAccessKey: 'fixture',
    timeoutMs: 500, fetch: async () => new Response(null, { status: 404 }),
  });
  const planOptions = {
    material: { releaseId, sha256: grant.materialSha256 },
    approval: reauthenticated, execution: { runId: '9901', runAttempt: 1 },
    store: persistentStore, renewal: captures,
    capturePlan: async () => { planCaptures += 1; return durablePlan; },
    archive: {
      getBySha256: async sha => {
        if (!artifactStore.has(sha)) return absentArchive.getBySha256(sha);
        return Buffer.from(artifactStore.get(sha));
      },
      publishBySha256: async (sha, bytes) => {
        archiveWrites += 1;
        artifactStore.set(sha, Buffer.from(bytes));
        throw new Error('artifact acknowledgement lost');
      },
    },
  };
  await assert.rejects(authorityCli.executeB2PersistentPlanCheckpoint(planOptions), /artifact acknowledgement lost/u);
  const restarted = { ...planOptions, execution: { runId: '9909', runAttempt: 1 } };
  const durable = await authorityCli.executeB2PersistentPlanCheckpoint(restarted);
  assert.equal(durable.checkpoint.status, 'VERIFIED');
  assert.deepEqual(durable.plan, durablePlan);
  const resumedOptions = { ...restarted,
    capturePlan: async () => assert.fail('historical plan cannot read the post-migration ledger') };
  assert.deepEqual((await authorityCli.executeB2PersistentPlanCheckpoint(resumedOptions)).plan, durablePlan);
  assert.equal(planCaptures, 3, 'validate the pending evidence once again before it is dispatched');
  assert.equal(archiveWrites, 1);
  const gate = { environmentId: '19', baseline: 'confirmed' };
  const gateRun = { runId: '9910', runAttempt: 1 };
  const gateOptions = { ...resumedOptions, execution: gateRun,
    inspectGate: async () => gate, archive: { ...planOptions.archive, publishBySha256: async (sha, bytes) => {
      artifactStore.set(sha, Buffer.from(bytes));
    } } };
  await assert.rejects(authorityCli.executeB2PersistentGateCheckpoint({ ...gateOptions,
    archive: { ...gateOptions.archive, publishBySha256: async () => { throw new Error('lost before archive write'); } } }),
  /lost before archive write/u);
  const stalled = (await issuerModule.createB2ReleaseConsentControl(persistentStore).readActive(reauthenticated)).checkpoints.at(-1);
  assert.equal(stalled.stage, 'gate');
  assert.equal(stalled.dispatchedAt, null);
  await assert.rejects(authorityCli.executeB2PersistentGateCheckpoint({ ...gateOptions,
    execution: { runId: '9911', runAttempt: 1 },
    archive: { ...gateOptions.archive, getBySha256: async sha => {
      if (sha === stalled.expectedPostStateSha256) throw Object.assign(new Error('transport unavailable'),
        { code: 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE' });
      return gateOptions.archive.getBySha256(sha);
    } },
    inspectGate: async () => assert.fail('ambiguous read must preserve the pending readiness reservation'),
  }), /transport unavailable/u);
  assert.equal((await issuerModule.createB2ReleaseConsentControl(persistentStore).readActive(reauthenticated))
    .checkpoints.at(-1).intentId, stalled.intentId);
  const checkedGate = await authorityCli.executeB2PersistentGateCheckpoint({ ...gateOptions,
    execution: { runId: '9911', runAttempt: 1 } });
  assert.equal(checkedGate.checkpoint.status, 'VERIFIED');
  assert.equal(checkedGate.checkpoint.stage, 'gate');
  assert.equal(checkedGate.gate.planSha256, durable.checkpoint.expectedPostStateSha256);
  assert.ok(checkedGate.checkpoint.fence > durable.checkpoint.fence);
  let revokedHead = savedHead;
  let revokedRevision = savedRevision;
  let interruptRetirement = true;
  const revokedHistory = [];
  const revocableStore = {
    readHead: async () => revokedHead,
    compareAndSwap: async (etag, bytes) => {
      assert.equal(etag, revokedHead.etag);
      const nextRow = JSON.parse(bytes).consents[0];
      if (interruptRetirement && nextRow.status === 'REVOKED' && nextRow.checkpoints.at(-1).stage === 'gate') {
        interruptRetirement = false;
        throw new Error('journal unavailable before retirement');
      }
      revokedHead = { etag: `"${String(++revokedRevision).padStart(32, '0')}"`, bytes: Buffer.from(bytes), sha256: hash(bytes) };
      revokedHistory.push(nextRow);
      return revokedHead;
    },
  };
  const revocableControl = issuerModule.createB2ReleaseConsentControl(revocableStore);
  let authorityCaptures = 0;
  await assert.rejects(authorityCli.executeB2PersistentAuthorityCheckpoint({ ...gateOptions,
    store: revocableStore, archive: { ...gateOptions.archive,
      publishBySha256: async () => assert.fail('revoked authority must not be archived') },
    prepareAuthority: async () => {
      if (++authorityCaptures === 2) await revocableControl.record(revoke);
      return { catalogSha256: 'a'.repeat(64) };
    } }));
  assert.equal(authorityCaptures, 2);
  const interruptedRevocation = JSON.parse(revokedHead.bytes).consents[0];
  assert.equal(interruptedRevocation.status, 'REVOKED');
  assert.equal(interruptedRevocation.checkpoints.at(-1).stage, 'authority');
  assert.equal(interruptedRevocation.checkpoints.at(-1).dispatchedAt, null);
  await revocableControl.record(revoke);
  const afterRetirement = revokedRevision;
  await revocableControl.record(revoke);
  assert.equal(revokedRevision, afterRetirement, 'the exact authenticated revocation replay adds no revision after retirement');
  assert.deepEqual(revokedHistory.filter(row => row.status === 'REVOKED').map(row => row.checkpoints.at(-1).stage),
    ['authority', 'gate'], 'the immutable revocation revision preserves the pending entry before retiring it');
  const revokedConsent = JSON.parse(revokedHead.bytes).consents[0];
  assert.equal(revokedConsent.status, 'REVOKED');
  assert.deepEqual(revokedConsent.checkpoints.map(item => [item.stage, item.status]), [
    ['plan', 'VERIFIED'], ['gate', 'VERIFIED'],
  ], 'revocation retires only the unstamped readiness reservation');
  const rejectedArchive = { ...gateOptions.archive, publishBySha256: async () => {
    throw new Error('archive publication rejected');
  } };
  await assert.rejects(authorityCli.executeB2PersistentAuthorityCheckpoint({ ...gateOptions,
    execution: { runId: '9912', runAttempt: 1 }, archive: rejectedArchive,
    prepareAuthority: async () => ({ catalogSha256: 'a'.repeat(64), financePrestate: { runId: '9912' } }),
  }), /archive publication rejected/u);
  const pendingAuthority = (await issuerModule.createB2ReleaseConsentControl(persistentStore).readActive(reauthenticated))
    .checkpoints.at(-1);
  assert.equal(pendingAuthority.status, 'PENDING');
  assert.equal(pendingAuthority.dispatchedAt, null);
  const beforeAuthority = savedRevision;
  const authority = await authorityCli.executeB2PersistentAuthorityCheckpoint({ ...gateOptions,
    execution: { runId: '9913', runAttempt: 1 },
    prepareAuthority: async ({ gate: prerequisite }) => {
      assert.equal(prerequisite.planSha256, durable.checkpoint.expectedPostStateSha256);
      return { catalogSha256: 'a'.repeat(64), financePrestate: { runId: '9913' } };
    } });
  assert.equal(authority.checkpoint.status, 'VERIFIED');
  assert.notEqual(authority.checkpoint.expectedPostStateSha256, pendingAuthority.expectedPostStateSha256);
  assert.equal(authority.authority.financePrestate.runId, '9913');
  assert.equal(authority.authority.gateSha256, checkedGate.checkpoint.expectedPostStateSha256);
  assert.equal(savedRevision - beforeAuthority, 4, 'retire missing unstamped authority, then reserve, dispatch and reconcile via CAS');
  await t.test('persistent migration checkpoints authenticate prerequisites and reconcile provider effects', async cases => {
    const migrationPath = 'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql';
    const migrationVersion = '20261108061946';
    const migrationBytes = 'select 1;';
    const migration = { path: migrationPath, version: migrationVersion, sha256: hash(migrationBytes) };
    const material = { ...issuerModule.computeB2ReleaseMaterialScope(materialInput),
      manifest: { migration, cron: { name: 'process-scheduled-publications-b2', schedule: '* * * * *',
        command: 'select public.wake_scheduled_publications_b2_v1()' } } };
    const { scope } = material;
    const beforeLedger = [{ version: '20261009021414', name: 'creator_premium_b5_creator_management_ux' }];
    const predecessor = { ledgerSha256: hash(canonicalJson(beforeLedger)),
      cron: { schema_version: 1, complete: true, count: 0, items: [] }, historicalAdvisorItems: [] };
    const successorCatalog = b2SyntheticCompleteSuccessorCatalog({ schemaVersion: 2 });
    const databaseRecords = successorCatalog.records.filter(record => record.kind !== 'function_inventory');
    const afterLedger = [...beforeLedger, { version: migrationVersion, name: 'web_control_centers_b2_scheduled_publishing' }];
    const afterCron = { ...predecessor.cron, count: 1, items: [{ jobid: '99', jobname: material.manifest.cron.name,
      schedule: material.manifest.cron.schedule, command: material.manifest.cron.command, active: true,
      username: 'postgres', database: 'postgres' }] };
    const unchanged = { state: 'UNCHANGED', ledgerSha256: predecessor.ledgerSha256, cron: predecessor.cron };
    const verified = { state: 'VERIFIED', ledgerSha256: hash(canonicalJson(afterLedger)), cron: afterCron,
      catalog: { count: 115, sha256: hash(canonicalJson(databaseRecords)) } };
    const readinessPlan = { ...planReadOnlyMigrations({ projectRef: scope.projectRef, sourceSha: SHA,
      migrationsEnabled: true, localFiles: [
        { path: 'supabase/migrations/20261009021414_creator_premium_b5_creator_management_ux.sql', content: 'select 0;' },
        { path: migrationPath, content: migrationBytes },
      ], remoteRows: beforeLedger.map(({ version }) => ({ version })),
      manifest: { identity: { approved_sha: SHA }, resources: { migrations: [migration] } },
    }), remote_migration_inventory_sha256: predecessor.ledgerSha256 };
    const executeMigrations = authorityCli.executeB2PersistentMigrationsCheckpoint;
    async function prepared({ stopAfter, migrationPrestate = predecessor } = {}) {
      let head = { etag: '"' + '0'.repeat(32) + '"', bytes: genesis, sha256: hash(genesis) };
      let revision = 0;
      let progress = unchanged;
      let applies = 0;
      const archiveBytes = new Map();
      const store = {
        readHead: async () => head,
        compareAndSwap: async (etag, bytes) => {
          if (head.etag !== etag) return null;
          head = { etag: '"' + String(++revision).padStart(32, '0') + '"', bytes: Buffer.from(bytes), sha256: hash(bytes) };
          return head;
        },
      };
      const archive = {
        getBySha256: async sha => {
          if (!archiveBytes.has(sha)) throw Object.assign(new Error('missing archived readiness proof'),
            { code: 'PRIVATE_AUTHORITY_VERSION_UNAVAILABLE' });
          return Buffer.from(archiveBytes.get(sha));
        },
        publishBySha256: async (sha, bytes) => { archiveBytes.set(sha, Buffer.from(bytes)); },
      };
      const control = issuerModule.createB2ReleaseConsentControl(store);
      await control.record(reauthenticated);
      const options = { material, store, archive, approval: reauthenticated, renewal: captures,
        execution: { runId: '9930', runAttempt: 1 } };
      const plan = await authorityCli.executeB2PersistentPlanCheckpoint({ ...options, capturePlan: async () => readinessPlan });
      const gate = stopAfter === 'plan' ? null : await authorityCli.executeB2PersistentGateCheckpoint({ ...options,
        inspectGate: async () => ({ environmentId: '19', policySha256: scope.policySha256,
          baselineSha: scope.baselineSha, manifestSha256: scope.manifestSha256, autoDeploy: 'OFF' }) });
      const authority = stopAfter ? null : await authorityCli.executeB2PersistentAuthorityCheckpoint({ ...options,
        prepareAuthority: async () => ({ approvedSha: SHA, publicContractSha256: scope.publicContractSha256,
          migrationPrestate, successorCatalog }) });
      return {
        options: { ...options, verifyExecution: async () => ({ ...options.execution, releaseId }),
          captureProgress: async input => {
            assert.deepEqual(input, { predecessor: migrationPrestate, successorCatalog });
            return progress;
          },
          applyMigration: async ({ verifyMutation, dispatchApply }) => {
            await verifyMutation({ minimumValidityMs: 150_000 });
            await verifyMutation({ minimumValidityMs: 125_000 });
            await dispatchApply(() => () => {
              applies += 1;
              progress = verified;
            }, { minimumValidityMs: 125_000 });
          } },
        corrupt: stage => archiveBytes.set({ plan, gate, authority }[stage].checkpoint.expectedPostStateSha256, Buffer.from('{}')),
        consent: () => JSON.parse(head.bytes).consents[0],
        applied: () => applies,
        observe: value => { progress = value; },
        revoke: () => control.record(revoke),
      };
    }
    const restart = options => {
      const execution = { runId: '9931', runAttempt: 1 };
      return { ...options, execution, verifyExecution: async () => ({ ...execution, releaseId }) };
    };
    await cases.test('the authenticated execution must match the release and exact attempt', async () => {
      for (const divergent of [{ runId: '9999' }, { runAttempt: 2 }, { releaseId: 'another-release' }]) {
        const ready = await prepared();
        await assert.rejects(executeMigrations({ ...ready.options,
          verifyExecution: async () => ({ ...ready.options.execution, releaseId, ...divergent }) }));
        assert.equal(ready.applied(), 0);
        assert.equal(ready.consent().checkpoints.at(-1).stage, 'authority');
      }
    });
    await cases.test('missing or corrupt readiness archives prevent the migration', async () => {
      const notReady = await prepared({ stopAfter: 'plan' });
      await assert.rejects(executeMigrations(notReady.options));
      assert.equal(notReady.applied(), 0);
      for (const stage of ['plan', 'gate', 'authority']) {
        const ready = await prepared();
        ready.corrupt(stage);
        await assert.rejects(executeMigrations(ready.options));
        assert.equal(ready.applied(), 0);
        assert.equal(ready.consent().checkpoints.at(-1).stage, 'authority');
      }
      const unlinked = await prepared({ migrationPrestate: { ...predecessor, ledgerSha256: 'e'.repeat(64) } });
      await assert.rejects(executeMigrations(unlinked.options));
      assert.equal(unlinked.applied(), 0);
    });
    await cases.test('a lost acknowledgement reconciles a migration exactly once', async () => {
      const ready = await prepared();
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: async input => {
        await ready.options.applyMigration(input);
        throw new Error('provider acknowledgement lost');
      } }), /provider acknowledgement lost/u);
      assert.equal(ready.consent().checkpoints.at(-1).status, 'PENDING');
      await executeMigrations({ ...restart(ready.options), applyMigration: async () => assert.fail('migration replayed') });
      assert.equal(ready.consent().checkpoints.at(-1).status, 'VERIFIED');
      assert.equal(ready.applied(), 1);
    });
    await cases.test('a divergent database catalog cannot complete the checkpoint', async () => {
      const ready = await prepared();
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: async input => {
        await ready.options.applyMigration(input);
        ready.observe({ ...verified, catalog: { ...verified.catalog, sha256: 'f'.repeat(64) } });
      } }));
      assert.equal(ready.consent().checkpoints.at(-1).status, 'PENDING');
      await assert.rejects(executeMigrations({ ...restart(ready.options),
        applyMigration: async () => assert.fail('divergent migration replayed') }));
      assert.equal(ready.applied(), 1);
    });
    await cases.test('revocation between authenticated mutation boundaries blocks apply', async () => {
      const ready = await prepared();
      const projectRef = scope.projectRef;
      const poolerHost = 'aws-0-us-east-1.pooler.supabase.com';
      const requests = [];
      const commands = [];
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: ({ verifyMutation, dispatchApply }) =>
        runB2ExplicitConnection({
          phase: 'apply', projectRef, host: `db.${projectRef}.supabase.co`, token: 'fixture',
          cwd: tmpdir(), manifest: material.manifest,
          verifyContext: async () => ({ cliVersion: '2.120.0', effectiveConfigVerified: true }),
          verifyMutation, dispatchApply,
          request: async ({ method, url }) => {
            requests.push(method);
            if (method === 'GET' && url.endsWith('/config/database/pooler')) {
              return [{ database_type: 'PRIMARY', db_user: `postgres.${projectRef}`, db_host: poolerHost, db_port: 6543,
                db_name: 'postgres', pool_mode: 'transaction',
                connection_string: `postgresql://postgres.${projectRef}:[YOUR-PASSWORD]@${poolerHost}:6543/postgres` }];
            }
            assert.equal(method, 'POST');
            assert.ok(url.endsWith('/cli/login-role'));
            return { role: 'cli_login_postgres', password: 'fixture-role-password', ttl_seconds: 300 };
          },
          execute: async ({ args }) => {
            commands.push(args[1]);
            assert.equal(args[1], 'query');
            await ready.revoke();
            return { exitCode: 0, stdout: '[{"ok":true}]' };
          },
        }) }), error => readB2ExplicitConnectionDiagnostic(error)?.boundary === 'APPLY');
      assert.deepEqual(requests, ['GET', 'POST']);
      assert.deepEqual(commands, ['query']);
      assert.equal(ready.consent().status, 'REVOKED');
      assert.equal(ready.consent().checkpoints.at(-1).status, 'PENDING');
      assert.equal(ready.consent().checkpoints.at(-1).dispatchedAt, null);
      await assert.rejects(executeMigrations({ ...restart(ready.options),
        applyMigration: async () => assert.fail('revoked migration replayed') }));
      assert.equal(ready.applied(), 0);
    });
    await cases.test('an unchanged read after dispatch is unresolved and never permits replay', async () => {
      const ready = await prepared();
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: async ({ verifyMutation, dispatchApply }) => {
        await verifyMutation({ minimumValidityMs: 125_000 });
        await dispatchApply(() => () => { throw new Error('provider result is unknown'); }, { minimumValidityMs: 125_000 });
      } }), /provider result is unknown/u);
      const pending = ready.consent().checkpoints.at(-1);
      assert.ok(pending.dispatchedAt);
      await executeMigrations({ ...restart(ready.options), applyMigration: async () => assert.fail('ambiguous migration replayed') });
      assert.deepEqual(ready.consent().checkpoints.at(-1), pending);
      assert.equal(ready.applied(), 0);
    });
    await cases.test('interrupted preflight can be repeated before a SQL apply is dispatched', async () => {
      const ready = await prepared();
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: async ({ verifyMutation }) => {
        await verifyMutation({ minimumValidityMs: 125_000 });
        throw new Error('temporary credential expired before SQL apply');
      } }), /temporary credential expired before SQL apply/u);
      const reservation = ready.consent().checkpoints.at(-1);
      assert.equal(reservation.dispatchedAt, null);
      assert.equal(ready.applied(), 0);
      const resumed = await executeMigrations(restart(ready.options));
      assert.equal(resumed.checkpoint.status, 'VERIFIED');
      assert.equal(ready.applied(), 1);
      assert.ok(resumed.checkpoint.fence > reservation.fence);
    });
    await cases.test('a retired preflight cannot apply from its old fence', async () => {
      const ready = await prepared();
      const preflight = Promise.withResolvers();
      const resumeOld = Promise.withResolvers();
      const oldRun = executeMigrations({ ...ready.options, applyMigration: async ({ verifyMutation, dispatchApply }) => {
        await verifyMutation({ minimumValidityMs: 125_000 });
        preflight.resolve();
        await resumeOld.promise;
        await dispatchApply(() => assert.fail('retired fence dispatched SQL'), { minimumValidityMs: 125_000 });
      } });
      const blocked = assert.rejects(oldRun);
      try {
        await Promise.race([preflight.promise, oldRun]);
        const resumed = await executeMigrations(restart(ready.options));
        assert.equal(resumed.checkpoint.status, 'VERIFIED');
      } finally {
        resumeOld.resolve();
        await blocked;
      }
      assert.equal(ready.applied(), 1);
    });
    await cases.test('a preparation failure retires the still-unstamped SQL intent', async () => {
      const ready = await prepared();
      let claimed;
      await assert.rejects(executeMigrations({ ...ready.options, applyMigration: async ({ verifyMutation, dispatchApply }) => {
        await verifyMutation({ minimumValidityMs: 125_000 });
        await dispatchApply(() => {
          claimed = ready.consent().checkpoints.at(-1);
          throw new Error('credential budget expired before launch');
        }, { minimumValidityMs: 125_000 });
      } }), /credential budget expired before launch/u);
      assert.equal(claimed.dispatchedAt, null);
      assert.equal(ready.consent().checkpoints.at(-1).stage, 'authority');
      assert.equal(ready.applied(), 0);
      const resumed = await executeMigrations(restart(ready.options));
      assert.equal(resumed.checkpoint.status, 'VERIFIED');
      assert.ok(resumed.checkpoint.fence > claimed.fence);
      assert.equal(ready.applied(), 1);
    });
  });
  artifactStore.set(durable.checkpoint.expectedPostStateSha256, Buffer.from('{}\n'));
  await assert.rejects(authorityCli.executeB2PersistentPlanCheckpoint(resumedOptions));
  let observedEffect = null;
  let effectReads = 0;
  const verifyEffect = async intent => {
    effectReads += 1;
    assert.equal(intent.releaseId, releaseId);
    return observedEffect;
  };
  const executor = issuerModule.createB2ReleaseConsentControl(adapter, { verifyEffect });
  const baseIntent = { stage: 'plan', runId: '9901', runAttempt: 1,
    minimumValidityMs: 10_000, expectedPostStateSha256: 'e'.repeat(64), evidence };
  await assert.rejects(executor.admit(reauthenticated, { ...baseIntent, evidence: structuredClone(evidence) }));
  await assert.rejects(executor.admit(reauthenticated, { ...baseIntent, stage: 'migrations' }));
  const racers = await Promise.allSettled([executor.admit(reauthenticated, baseIntent),
    executor.admit(reauthenticated, { ...baseIntent, runId: '9902' })]);
  assert.equal(racers.filter(result => result.status === 'fulfilled').length, 1);
  const permit = racers.find(result => result.status === 'fulfilled').value;
  const { fence } = permit;
  let dispatches = 0;
  await assert.rejects(executor.dispatch(structuredClone(permit), () => { dispatches += 1; }));
  await executor.dispatch(permit, () => { dispatches += 1; });
  await assert.rejects(executor.dispatch(permit, () => { dispatches += 1; }));
  assert.equal(dispatches, 1);
  const resumed = issuerModule.createB2ReleaseConsentControl(adapter, { verifyEffect });
  await assert.rejects(resumed.verifyActiveDispatch(permit, captures));
  assert.equal((await resumed.reconcile(reauthenticated)).status, 'PENDING');
  await assert.rejects(resumed.admit(reauthenticated, { ...baseIntent, runId: '9903' }));
  observedEffect = 'f'.repeat(64);
  await assert.rejects(resumed.reconcile(reauthenticated));
  observedEffect = baseIntent.expectedPostStateSha256;
  const recovered = await resumed.reconcile(reauthenticated);
  assert.equal(recovered.status, 'VERIFIED');
  assert.equal(recovered.fence, fence);
  assert.equal(effectReads, 3);
  t.mock.timers.setTime(Date.now() + 3 * 3_600_000);
  await assert.rejects(resumed.admit(reauthenticated, { ...baseIntent, stage: 'gate', runId: '9903' }));
  const renewed = await captures.current(10_000);
  const timeBeforeExpiredAdmission = Date.now();
  afterWrite = () => {
    t.mock.timers.setTime(Date.parse(renewed.validUntil));
    afterWrite = () => {};
  };
  await assert.rejects(resumed.admit(reauthenticated, { ...baseIntent, stage: 'gate', evidence: renewed }));
  // No permit was returned, so this attempt can never have reached a provider.
  assert.equal((await resumed.reconcile(reauthenticated)).stage, 'plan');
  t.mock.timers.setTime(timeBeforeExpiredAdmission);
  const next = await resumed.admit(reauthenticated, { ...baseIntent, stage: 'gate', runId: '9903', evidence: renewed });
  assert.ok(next.fence > fence);
  await resumed.dispatch(next, () => {});
  await resumed.reconcile(reauthenticated);
  const migration = { stage: 'migrations', runId: '9903', runAttempt: 1,
    minimumValidityMs: 10_000, expectedPostStateSha256: 'a'.repeat(64) };
  await assert.rejects(resumed.admit(reauthenticated, { ...migration, evidence: renewed }));
  await resumed.executeStage(reauthenticated, { ...migration, stage: 'authority' }, captures, () => {
    observedEffect = migration.expectedPostStateSha256;
  });
  let applies = 0;
  await assert.rejects(resumed.executeStage(reauthenticated, migration, captures, async active => {
    await assert.rejects(resumed.verifyActiveDispatch(structuredClone(active), captures));
    t.mock.timers.setTime(Date.now() + 3 * 3_600_000);
    await resumed.verifyActiveDispatch(active, captures, 125_000);
    const checkedAt = Date.now();
    const secondBefore = await captures.current(125_000);
    t.mock.timers.setTime(checkedAt + 1_000);
    await assert.rejects(resumed.verifyActiveDispatch(active, { current() {
      t.mock.timers.setTime(checkedAt);
      return secondBefore;
    } }, 125_000));
    t.mock.timers.setTime(checkedAt + 1_000);
    applies += 1;
    throw new Error('migration acknowledgment lost');
  }), /migration acknowledgment lost/u);
  observedEffect = migration.expectedPostStateSha256;
  const afterMigration = issuerModule.createB2ReleaseConsentControl(adapter, { verifyEffect });
  assert.equal((await afterMigration.executeStage(reauthenticated, { ...migration, runId: '9904' },
    captures, () => { applies += 1; })).status, 'VERIFIED');
  assert.equal(applies, 1);
  assert.equal((await resumed.reconcile(reauthenticated)).stage, 'migrations');
  const edgeEvidence = await captures.current(10_000);
  delayNextWrite = true;
  await assert.rejects(resumed.admit(reauthenticated, { ...baseIntent, stage: 'function:ai-handoff',
    runId: '9904', evidence: edgeEvidence }));
  assert.equal(delayedWrite(), null, 'a late journal write must lose after a known non-dispatch');
  const edge = await resumed.admit(reauthenticated, { ...baseIntent, stage: 'function:ai-handoff',
    expectedPostStateSha256: 'b'.repeat(64), runId: '9904', evidence: edgeEvidence });
  await assert.rejects(resumed.dispatch(edge, async active => {
    await resumed.verifyActiveDispatch(active, captures);
    await restartedControl.record(revoke);
    await assert.rejects(resumed.verifyActiveDispatch(active, captures));
    throw new Error('runner interrupted');
  }), /runner interrupted/u);
  // The executor times out after sending the request. The old Edge state says nothing about dispatch.
  observedEffect = null;
  const afterTimeout = issuerModule.createB2ReleaseConsentControl(adapter, { verifyEffect });
  assert.equal((await afterTimeout.reconcile(reauthenticated)).status, 'PENDING');
  await assert.rejects(afterTimeout.admit(reauthenticated, { ...baseIntent, stage: edge.stage, evidence: edgeEvidence }));

  const recoveryReference = await resumed.readReconciliationReference(materialInput);
  const recoveryApproval = await observer().authenticatePersistentOwnerDecision({ materialInput, ...recoveryReference });
  observedEffect = edge.expectedPostStateSha256;
  await assert.rejects(afterTimeout.reconcile(recoveryApproval), 'provider evidence must be archived before advancing');
  const providerReceiptSha256 = 'c'.repeat(64);
  observedEffect = { postStateSha256: edge.expectedPostStateSha256, providerReceiptSha256 };
  const recoveredEdge = await afterTimeout.reconcile(recoveryApproval);
  assert.equal(recoveredEdge.status, 'VERIFIED', 'an admitted effect can be reconciled after revocation');
  assert.equal(recoveredEdge.providerReceiptSha256, providerReceiptSha256);
  observedEffect = { ...observedEffect, providerReceiptSha256: 'd'.repeat(64) };
  await assert.rejects(afterTimeout.reconcile(recoveryApproval, recoveredEdge), 'a verified receipt cannot be replaced');
  await assert.rejects(resumed.readReconciliationReference(materialInput));
  await assert.rejects(resumed.admit(reauthenticated, { ...baseIntent, stage: 'function:cleanup-stale-media-uploads', evidence: renewed }));
  await assert.rejects(restartedControl.readApprovalReference(materialInput));
  await assert.rejects(control.readActive(reauthenticated));
  await assert.rejects(control.record(authenticated));
  await assert.rejects(control.record(structuredClone(revoke)));
  head = null;
  await assert.rejects(control.record(authenticated), 'loss of ledger cannot reopen the old approval');
  assert.equal(writes, 20);
});

function readCandidateDescriptorBytes(repositoryRoot = process.cwd()) {
  const liveBytes = readFileSync(path.join(repositoryRoot, DESCRIPTOR_PATH));
  const live = JSON.parse(liveBytes.toString('utf8'));
  if (live.contract?.state === 'candidate') return liveBytes;
  assert.equal(live.contract?.state, 'approved');
  assert.match(live.contract.reviewed_source_sha, /^[0-9a-f]{40}$/u);
  return execFileSync('git', ['-C', repositoryRoot, 'cat-file', 'blob',
    `${live.contract.reviewed_source_sha}:${DESCRIPTOR_PATH}`]);
}

function createCandidateRepositoryFixture({ historical = false, isolated = false } = {}) {
  const currentRoot = process.cwd();
  const live = JSON.parse(readFileSync(path.join(currentRoot, DESCRIPTOR_PATH), 'utf8'));
  if (!historical && !isolated && live.contract?.state === 'candidate') {
    return Object.freeze({ repositoryRoot: currentRoot,
      approvedSha: execFileSync('git', ['-C', currentRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      approvedTreeSha: execFileSync('git', ['-C', currentRoot, 'rev-parse', 'HEAD^{tree}'],
        { encoding: 'utf8' }).trim(), cleanup() {} });
  }
  const approvedSha = historical ? 'a4e7752ac0a191f97ac8228c9621fff5659f6a67'
    : live.contract?.state === 'candidate'
      ? execFileSync('git', ['-C', currentRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      : live.contract?.reviewed_source_sha;
  assert.match(approvedSha, /^[0-9a-f]{40}$/u);
  const approvedTreeSha = execFileSync('git', ['-C', currentRoot, 'rev-parse', `${approvedSha}^{tree}`],
    { encoding: 'utf8' }).trim();
  const parent = mkdtempSync(path.join(process.platform === 'win32' ? path.dirname(currentRoot) : tmpdir(),
    'nelyon-b2-candidate-repository-'));
  const repositoryRoot = path.join(parent, 'worktree');
  execFileSync('git', ['-C', currentRoot, 'worktree', 'add', '--detach', repositoryRoot,
    approvedSha], { stdio: 'ignore' });
  return Object.freeze({ repositoryRoot, approvedSha, approvedTreeSha, cleanup() {
      execFileSync('git', ['-C', currentRoot, 'worktree', 'remove', repositoryRoot],
        { stdio: 'ignore' });
      rmSync(parent, { recursive: true, force: true });
    } });
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function storedZip(name, bytes, { streamed = false } = {}) {
  const nameBytes = Buffer.from(name, 'utf8');
  const crc = crc32(bytes);
  const local = Buffer.alloc(30 + nameBytes.length);
  const flags = streamed ? 0x0808 : 0x0800;
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6);
  if (!streamed) {
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22);
  }
  local.writeUInt16LE(nameBytes.length, 26); nameBytes.copy(local, 30);
  const descriptor = streamed ? Buffer.alloc(16) : Buffer.alloc(0);
  if (streamed) {
    descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(bytes.length, 8); descriptor.writeUInt32LE(bytes.length, 12);
  }
  const central = Buffer.alloc(46 + nameBytes.length);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8); central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20);
  central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(nameBytes.length, 28); nameBytes.copy(central, 46);
  if (streamed) central.writeUInt32LE(0x81a40000, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length + bytes.length + descriptor.length, 16);
  return Buffer.concat([local, bytes, descriptor, central, end]);
}

function observation({ approvedSha = SHA, approvedTreeSha = TREE } = {}) {
  const names = [
    'ai-handoff', 'cleanup-stale-media-uploads', 'content-safety-scan', 'create-media-upload',
    'finalize-media-upload', 'get-media-url', 'video-semantic-index',
    ...Array.from({ length: 27 }, (_, index) => `existing-${String(index).padStart(2, '0')}`),
  ].sort();
  const items = names.map((slug, index) => ({ slug, status: 'ACTIVE', version: index + 1,
    verify_jwt: ['content-safety-scan', 'create-media-upload', 'finalize-media-upload', 'get-media-url', 'video-semantic-index']
      .includes(slug), ezbr_sha256: hash(Buffer.from(slug)) }));
  const baselineItems = [];
  const unsigned = {
    schemaVersion: 1,
    kind: 'nelyon-b2-authority-observation-v1',
    projectRef: 'aewwdlvbwpczqyvkwvvj',
    repository: REPOSITORY,
    approvedSha,
    approvedTreeSha,
    startedAt: '2026-11-22T10:00:00.000Z',
    completedObservedAt: '2026-11-22T10:01:00.000Z',
    backup: { schemaVersion: 2, provider: 'supabase', kind: 'physical',
      projectRefSha256: hash(Buffer.from('aewwdlvbwpczqyvkwvvj')), evidenceSha256: '3'.repeat(64),
      status: 'COMPLETED', insertedAt: '2026-11-22T09:30:00.000Z',
      completedObservedAt: '2026-11-22T10:01:00.000Z', expiresAt: '2026-11-23T09:30:00.000Z' },
    functionInventory: { schemaVersion: 1, complete: true, count: items.length, items,
      sha256: hash(Buffer.from(canonicalJson(items))) },
    securityAdvisor: { schemaVersion: 1, baselineSha256: hash(Buffer.from(canonicalJson(baselineItems))),
      baselineItems, findings: [] },
    vaultEdgeParity: { schemaVersion: 2, projectRef: 'aewwdlvbwpczqyvkwvvj',
      functionName: 'process-scheduled-publications', mechanism: 'supabase-vault-edge-nonce-hmac-sha256-v1',
      result: 'MATCH', observationId: '4'.repeat(64), vault: { secretName: 'call_dispatch_secret' },
      edge: { secretName: 'CALL_DISPATCH_SECRET' }, observedAt: '2026-11-22T10:01:00.000Z',
      expiresAt: '2026-11-22T12:01:00.000Z' },
  };
  return { ...unsigned, observationSha256: hash(Buffer.from(canonicalJson(unsigned))) };
}

function jsonResponse(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  return new Response(bytes, { status: 200, headers: { 'content-type': 'application/json',
    'content-length': String(bytes.length) } });
}

function fixture({ duplicate = false, issueCreatedAt = '2026-11-22T10:02:00Z', streamedArtifact = false,
  issueRunStatusSequence = ['in_progress'], issueJobStatusSequence = ['in_progress'],
  observationActorId = OWNER_ID, issueActorId = OWNER_ID,
  repositoryOwnerIds = [OWNER_ID, OWNER_ID], approvedSha = SHA, approvedTreeSha = TREE } = {}) {
  const observed = observation({ approvedSha, approvedTreeSha });
  const observationBytes = canonicalBytes(observed);
  const archive = storedZip('observation.json', observationBytes, { streamed: streamedArtifact });
  const preissuance = computeB2AuthorityPreissuance({
    repository: REPOSITORY, workflowPath: WORKFLOW, approvedSha, approvedTreeSha,
    publicContractSha256: '5'.repeat(64), manifestSha256: '6'.repeat(64), policySha256: '7'.repeat(64),
    baselineSha: '8'.repeat(40), runtimeClosureSha256: '9'.repeat(64),
    observationSha256: observed.observationSha256,
  });
  const releaseId = `b2-authority-${preissuance.preissuanceSha256}`;
  let currentIssueReleaseId = releaseId;
  const run = (id, issue = false) => ({ id: Number(id), run_attempt: 1,
    status: issue ? 'in_progress' : 'completed', conclusion: issue ? null : 'success', event: 'workflow_dispatch',
    head_branch: 'main', head_sha: approvedSha, path: WORKFLOW, created_at: issue
      ? issueCreatedAt : '2026-11-22T09:59:00Z',
    display_title: issue ? currentIssueReleaseId : 'Nelyon B2 authority observation',
    actor: { login: 'andressan101989', id: issue ? issueActorId : observationActorId },
    triggering_actor: { login: 'andressan101989', id: issue ? issueActorId : observationActorId },
    repository: { full_name: REPOSITORY } });
  const history = Array.from({ length: 100 }, (_, index) => ({ id: 10000 + index,
    display_title: `unrelated-${index}`, status: 'completed', conclusion: index % 2 ? 'success' : 'failure' }));
  history.unshift(run(ISSUE_RUN, true));
  if (duplicate) history[50] = { ...history[50], display_title: releaseId };
  const calls = [];
  let repositoryReads = 0;
  let issueRunReads = 0;
  let issueJobReads = 0;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    calls.push(`${url.pathname}${url.search}`);
    if (url.pathname === `/repos/${REPOSITORY}`) {
      const id = repositoryOwnerIds[Math.min(repositoryReads, repositoryOwnerIds.length - 1)];
      repositoryReads += 1;
      return jsonResponse({ owner: { login: 'andressan101989', id } });
    }
    if (url.pathname.endsWith(`/actions/runs/${OBSERVATION_RUN}/attempts/1`)) return jsonResponse(run(OBSERVATION_RUN));
    if (url.pathname.endsWith(`/actions/runs/${ISSUE_RUN}/attempts/1`)) {
      const status = issueRunStatusSequence[Math.min(issueRunReads, issueRunStatusSequence.length - 1)];
      issueRunReads += 1;
      return jsonResponse({ ...run(ISSUE_RUN, true), status, conclusion: null });
    }
    if (url.pathname.endsWith(`/git/commits/${approvedSha}`)) {
      return jsonResponse({ sha: approvedSha, tree: { sha: approvedTreeSha } });
    }
    if (url.pathname.endsWith(`/actions/runs/${OBSERVATION_RUN}/attempts/1/jobs`)) return jsonResponse({
      total_count: 1, jobs: [{ id: OBSERVATION_JOB_ID, run_id: Number(OBSERVATION_RUN), run_attempt: 1,
        name: 'Observe fresh B2 backup and Vault/Edge parity', status: 'completed', conclusion: 'success',
        head_sha: approvedSha }],
    });
    if (url.pathname.endsWith(`/actions/runs/${ISSUE_RUN}/attempts/1/jobs`)) {
      const status = issueJobStatusSequence[Math.min(issueJobReads, issueJobStatusSequence.length - 1)];
      issueJobReads += 1;
      return jsonResponse({ total_count: 1,
        jobs: [{ id: ISSUE_JOB_ID, run_id: Number(ISSUE_RUN), run_attempt: 1,
          name: 'Issue immutable B2 private authority', status, conclusion: null,
          head_sha: approvedSha }] });
    }
    if (url.pathname.endsWith(`/actions/runs/${OBSERVATION_RUN}/artifacts`)) return jsonResponse({ total_count: 1,
      artifacts: [{ id: ARTIFACT_ID, name: `nelyon-b2-authority-observation-${OBSERVATION_RUN}`,
        size_in_bytes: archive.length, digest: `sha256:${hash(archive)}`, expired: false,
        workflow_run: { id: Number(OBSERVATION_RUN), head_branch: 'main', head_sha: approvedSha } }] });
    if (url.pathname.endsWith(`/actions/artifacts/${ARTIFACT_ID}/zip`)) {
      if (init.headers?.accept !== 'application/vnd.github+json') {
        return new Response(JSON.stringify({ message: 'Unsupported Media Type' }), {
          status: 415,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(archive, { status: 200, headers: { 'content-type': 'application/zip',
        'content-length': String(archive.length) } });
    }
    if (url.pathname.endsWith('/actions/workflows/nelyon-production-release.yml/runs')) {
      const page = Number(url.searchParams.get('page'));
      const all = page === 1 ? history.slice(0, 100) : history.slice(100);
      return jsonResponse({ total_count: history.length, workflow_runs: all });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { observed, preissuance, releaseId, fetchImpl, calls, archive,
    issueRunReads: () => issueRunReads, issueJobReads: () => issueJobReads,
    setIssueReleaseId(value) { currentIssueReleaseId = value; history[0].display_title = value; } };
}

test('authenticated observation and owner dispatch approval bind exact GitHub provenance and paginate all statuses', async () => {
  const value = fixture({ streamedArtifact: true });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 });
  const observation = readTrustedB2AuthorityObservation(observed);
  assert.equal(observation.artifact.id, String(ARTIFACT_ID));
  assert.equal(observation.artifact.bytes, value.archive.length);
  assert.equal(observation.jobId, String(OBSERVATION_JOB_ID));
  const approved = await observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, releaseId: value.releaseId,
    preissuanceSha256: value.preissuance.preissuanceSha256, observation: observed });
  const approval = readTrustedB2AuthorityApproval(approved, observed);
  assert.equal(approval.approval.approvedAt, '2026-11-22T10:02:00.000Z');
  assert.equal(approval.actor.id, String(OWNER_ID));
  assert.equal(approval.actor.login, 'andressan101989');
  assert.equal(approval.triggeringActor.id, String(OWNER_ID));
  assert.equal(approval.jobId, String(ISSUE_JOB_ID));
  assert.ok(value.calls.some(call => call.includes('page=2')), 'complete workflow history was not paginated');
});

test('owner approval retries bounded transient GitHub run and job consistency without weakening validation', async () => {
  const value = fixture({
    issueRunStatusSequence: ['queued', 'in_progress', 'in_progress'],
    issueJobStatusSequence: ['queued', 'in_progress'],
  });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 });
  const approved = await observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, releaseId: value.releaseId,
    preissuanceSha256: value.preissuance.preissuanceSha256, observation: observed });
  assert.equal(readTrustedB2AuthorityApproval(approved, observed).runId, ISSUE_RUN);
  assert.equal(value.issueRunReads(), 3);
  assert.equal(value.issueJobReads(), 2);
});

test('owner approval is one-use and rejects a prior run with the deterministic preissuance release id', async () => {
  const value = fixture({ duplicate: true });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 });
  await assert.rejects(() => observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, releaseId: value.releaseId,
    preissuanceSha256: value.preissuance.preissuanceSha256, observation: observed }), error => {
    assert.equal(String(error), 'Error: B2 authority issuance blocked');
    assert.equal(JSON.stringify(error).includes(value.releaseId), false);
    return true;
  });
});

test('authenticated observation actor identities must equal the repository owner numeric identity', async () => {
  const value = fixture({ observationActorId: OWNER_ID + 1 });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  await assert.rejects(() => observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 }));
});

test('owner approval cannot switch numeric owner identity after the authenticated observation', async () => {
  const value = fixture({ issueActorId: OWNER_ID + 1, repositoryOwnerIds: [OWNER_ID, OWNER_ID + 1] });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 });
  await assert.rejects(() => observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, releaseId: value.releaseId,
    preissuanceSha256: value.preissuance.preissuanceSha256, observation: observed }));
});

test('owner approval must be dispatched strictly after the authenticated observation', async () => {
  const value = fixture({ issueCreatedAt: '2026-11-22T10:01:00Z' });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256 });
  await assert.rejects(() => observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, releaseId: value.releaseId,
    preissuanceSha256: value.preissuance.preissuanceSha256, observation: observed }));
});

test('plain observation, approval and preparation objects cannot reach the immutable publisher', async () => {
  let writes = 0;
  const publisher = { async publishBySha256() { writes += 1; throw new Error('must not run'); } };
  await assert.rejects(() => issueB2PrivateAuthority({
    preparation: Object.freeze({ schemaVersion: 1, result: 'B2_AUTHORITY_PREPARED' }),
    observation: Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_AUTHORITY_OBSERVATION' }),
    approval: Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_OWNER_APPROVAL' }),
    publisher,
    issuedAt: '2026-11-22T10:03:00.000Z',
  }));
  assert.equal(writes, 0);
});

test('only an authentic issuance receipt can materialize the exact approved public descriptor', () => {
  assert.equal(typeof issuerModule.readB2ApprovedDescriptorMaterialization, 'function');
  assert.throws(() => issuerModule.readB2ApprovedDescriptorMaterialization(Object.freeze({
    schemaVersion: 2,
    kind: 'nelyon-b2-private-authority-issuance-receipt-v2',
  })), error => {
    assert.equal(String(error), 'Error: B2 authority issuance blocked');
    return true;
  });
});

test('approved descriptor bytes are fully parsed before immutable provider publication', () => {
  const source = readFileSync(new URL('../scripts/nelyon-private-authority-issuer.mjs', import.meta.url), 'utf8');
  const descriptorParse = source.indexOf('parseB2ReleaseDescriptor(descriptorBytes, descriptorSha256)');
  const publication = source.indexOf('input.publisher.publishBySha256(authoritySha256, authorityBytes)');
  assert.ok(descriptorParse >= 0 && publication > descriptorParse);
});

test('R2 write/readback failures have a non-forgeable closed issuance diagnostic', async t => {
  assert.equal(typeof readB2AuthorityIssuanceDiagnostic, 'function');
  const candidate = createCandidateRepositoryFixture({ historical: true });
  t.after(candidate.cleanup);
  const { repositoryRoot, approvedSha, approvedTreeSha } = candidate;
  const value = fixture({ approvedSha, approvedTreeSha });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha, approvedTreeSha, expectedObservationSha256: value.observed.observationSha256 });
  const preparation = prepareB2AuthorityIssuance({ repositoryRoot, approvedSha, approvedTreeSha,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA, observation: observed });
  const summary = readB2AuthorityPreparationSummary(preparation);
  value.setIssueReleaseId(summary.releaseId);
  const approved = await observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha, approvedTreeSha, releaseId: summary.releaseId,
    preissuanceSha256: summary.preissuanceSha256, observation: observed });
  const privateMarker = 'PRIVATE_R2_PROVIDER_BODY_NEVER_EXPOSED';
  let failure;
  await assert.rejects(() => issueB2PrivateAuthority({ preparation, observation: observed,
    approval: approved, publisher: Object.freeze({ async publishBySha256() {
      throw new Error(`${privateMarker} https://private.example.invalid/authority status=503`);
    } }), issuedAt: '2026-11-22T10:03:00.000Z' }), error => {
    failure = error;
    assert.equal(String(error), 'Error: B2 authority issuance blocked');
    return true;
  });
  const diagnostic = readB2AuthorityIssuanceDiagnostic(failure);
  assert.deepEqual(diagnostic, Object.freeze({
    phase: 'AUTHORITY_ISSUANCE',
    category: 'R2_WRITE_READBACK',
  }));
  assert.equal(Object.isFrozen(diagnostic), true);
  assert.doesNotMatch(`${String(failure)}${JSON.stringify(diagnostic)}`,
    /PRIVATE_R2_PROVIDER_BODY|private\.example|503/iu);
  const forged = new Error('B2 authority issuance blocked');
  Object.defineProperty(forged, 'diagnostic', {
    value: { phase: 'AUTHORITY_ISSUANCE', category: 'R2_WRITE_READBACK' }, enumerable: true,
  });
  assert.equal(readB2AuthorityIssuanceDiagnostic(forged), undefined);
});

test('issuer preserves only the provider authenticated safe R2 subphase', async t => {
  const candidate = createCandidateRepositoryFixture({ historical: true });
  t.after(candidate.cleanup);
  const { repositoryRoot, approvedSha, approvedTreeSha } = candidate;
  const value = fixture({ approvedSha, approvedTreeSha });
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  const observed = await observer.authenticateObservation({ runId: OBSERVATION_RUN, runAttempt: 1,
    approvedSha, approvedTreeSha, expectedObservationSha256: value.observed.observationSha256 });
  const preparation = prepareB2AuthorityIssuance({ repositoryRoot, approvedSha, approvedTreeSha,
    integrationBaseSha: B2_AUTHORITY_INTEGRATION_BASE_SHA, observation: observed });
  const summary = readB2AuthorityPreparationSummary(preparation);
  value.setIssueReleaseId(summary.releaseId);
  const approved = await observer.authenticateOwnerApproval({ runId: ISSUE_RUN, runAttempt: 1,
    approvedSha, approvedTreeSha, releaseId: summary.releaseId,
    preissuanceSha256: summary.preissuanceSha256, observation: observed });
  const provider = createR2PrivateAuthorityPublisher({ accountId: 'a'.repeat(32),
    bucket: 'synthetic-authority', accessKeyId: 'synthetic-access',
    secretAccessKey: 'synthetic-secret', timeoutMs: 200,
    fetch: async () => new Response('PRIVATE_PROVIDER_BODY', { status: 403 }) });
  let failure;
  await assert.rejects(() => issueB2PrivateAuthority({ preparation, observation: observed,
    approval: approved, publisher: provider, issuedAt: '2026-11-22T10:03:00.000Z' }), error => {
    failure = error;
    return true;
  });
  assert.deepEqual(readB2AuthorityIssuanceDiagnostic(failure), Object.freeze({
    phase: 'AUTHORITY_ISSUANCE',
    category: 'R2_WRITE_READBACK',
    r2Phase: 'PUT_STATUS',
    httpStatus: 403,
  }));
  assert.doesNotMatch(`${String(failure)}${JSON.stringify(readB2AuthorityIssuanceDiagnostic(failure))}`,
    /PRIVATE_PROVIDER_BODY|synthetic-authority|synthetic-access|synthetic-secret/iu);
});

test('authority descriptor classifier accepts the initial candidate and an invariant approved renewal', () => {
  const candidateBytes = readCandidateDescriptorBytes();
  const candidate = classifyB2AuthorityIssuanceDescriptor({ descriptorBytes: candidateBytes,
    descriptorSha256: hash(candidateBytes), currentSha: SHA, currentTreeSha: TREE,
    integrationBaseSha: '3'.repeat(40) });
  assert.equal(candidate.mode, 'initial');
  assert.equal(candidate.reviewedSourceSha, SHA);
  assert.equal(candidate.reviewedSourceTreeSha, TREE);

  const approvedDescriptor = JSON.parse(candidateBytes.toString('utf8'));
  approvedDescriptor.contract.state = 'approved';
  approvedDescriptor.contract.release_ready = true;
  approvedDescriptor.contract.reviewed_source_sha = SHA;
  approvedDescriptor.contract.reviewed_source_tree_sha = TREE;
  approvedDescriptor.contract.integration_base_sha = '3'.repeat(40);
  approvedDescriptor.contract.advisor_authorization_contract_sha256 = '4'.repeat(64);
  approvedDescriptor.contract.advisor_authorization_verifier_sha256 = '5'.repeat(64);
  approvedDescriptor.contract.advisor_authorization_tests_sha256 = '6'.repeat(64);
  approvedDescriptor.contract.function_inventory = { before: 34, after: 35 };
  approvedDescriptor.contract.functions = approvedDescriptor.contract.functions.map((entry, index) => ({
    ...entry, source_sha256: String((index % 8) + 1).repeat(64),
    config_sha256: String(((index + 1) % 8) + 1).repeat(64),
  }));
  approvedDescriptor.public_contract_sha256 = hash(Buffer.from(canonicalJson(approvedDescriptor.contract), 'utf8'));
  approvedDescriptor.private_authority.sha256 = 'a'.repeat(64);
  const approvedBytes = Buffer.from(`${JSON.stringify(approvedDescriptor, null, 2)}\n`, 'utf8');
  const renewal = classifyB2AuthorityIssuanceDescriptor({ descriptorBytes: approvedBytes,
    descriptorSha256: hash(approvedBytes), currentSha: 'b'.repeat(40), currentTreeSha: 'c'.repeat(40),
    integrationBaseSha: '3'.repeat(40) });
  assert.equal(renewal.mode, 'renewal');
  assert.equal(renewal.reviewedSourceSha, SHA);
  assert.equal(renewal.reviewedSourceTreeSha, TREE);
  assert.equal(canonicalJson(renewal.descriptor.contract), canonicalJson(approvedDescriptor.contract));

  const invalidApproved = structuredClone(approvedDescriptor);
  invalidApproved.private_authority.sha256 = null;
  const invalidApprovedBytes = Buffer.from(`${JSON.stringify(invalidApproved)}\n`, 'utf8');
  assert.throws(() => classifyB2AuthorityIssuanceDescriptor({ descriptorBytes: invalidApprovedBytes,
    descriptorSha256: hash(invalidApprovedBytes), currentSha: 'b'.repeat(40), currentTreeSha: 'c'.repeat(40),
    integrationBaseSha: '3'.repeat(40) }));

  const invalidCandidate = JSON.parse(candidateBytes.toString('utf8'));
  invalidCandidate.private_authority.sha256 = 'd'.repeat(64);
  const invalidCandidateBytes = Buffer.from(`${JSON.stringify(invalidCandidate)}\n`, 'utf8');
  assert.throws(() => classifyB2AuthorityIssuanceDescriptor({ descriptorBytes: invalidCandidateBytes,
    descriptorSha256: hash(invalidCandidateBytes), currentSha: SHA, currentTreeSha: TREE,
    integrationBaseSha: '3'.repeat(40) }));
});

test('approved authority renewal permits only the descriptor metadata delta from reviewed source', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nelyon-b2-renewal-boundary-'));
  const git = args => execFileSync('git', ['-C', root, '-c', 'user.name=Nelyon Test',
    '-c', 'user.email=nelyon-test@example.invalid', ...args], { encoding: 'utf8' }).trim();
  try {
    git(['init']);
    mkdirSync(path.join(root, '.github'), { recursive: true });
    writeFileSync(path.join(root, '.github', 'nelyon-web-control-centers-b2-release-descriptor.json'),
      '{"state":"candidate"}\n', 'utf8');
    writeFileSync(path.join(root, 'reviewed.txt'), 'reviewed\n', 'utf8');
    git(['add', '--', '.github/nelyon-web-control-centers-b2-release-descriptor.json', 'reviewed.txt']);
    git(['commit', '-m', 'reviewed source']);
    const reviewedSourceSha = git(['rev-parse', 'HEAD']);
    const reviewedSourceTreeSha = git(['rev-parse', 'HEAD^{tree}']);
    writeFileSync(path.join(root, '.github', 'nelyon-web-control-centers-b2-release-descriptor.json'),
      '{"state":"approved"}\n', 'utf8');
    git(['add', '--', '.github/nelyon-web-control-centers-b2-release-descriptor.json']);
    git(['commit', '-m', 'authority metadata']);
    const currentSha = git(['rev-parse', 'HEAD']);
    const verified = verifyB2ApprovedDescriptorRenewalBoundary({ repositoryRoot: root, currentSha,
      reviewedSourceSha, reviewedSourceTreeSha });
    assert.deepEqual(verified, { schemaVersion: 1, result: 'B2_AUTHORITY_RENEWAL_BOUNDARY_VERIFIED' });
    assert.throws(() => verifyB2ApprovedDescriptorRenewalBoundary({ repositoryRoot: root, currentSha,
      reviewedSourceSha, reviewedSourceTreeSha: 'f'.repeat(40) }));

    writeFileSync(path.join(root, 'reviewed.txt'), 'unexpected change\n', 'utf8');
    git(['add', '--', 'reviewed.txt']);
    git(['commit', '-m', 'unexpected source change']);
    assert.throws(() => verifyB2ApprovedDescriptorRenewalBoundary({ repositoryRoot: root,
      currentSha: git(['rev-parse', 'HEAD']), reviewedSourceSha, reviewedSourceTreeSha }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('approved descriptor Git bytes are explicitly normalized to LF', () => {
  const attributes = readFileSync(new URL('../.gitattributes', import.meta.url), 'utf8');
  assert.match(attributes,
    /^\.github\/nelyon-web-control-centers-b2-release-descriptor\.json text eol=lf$/mu);
});

test('authority issuer rejects accessors and coercible identifiers without evaluating them', async () => {
  let reads = 0;
  const hostile = {
    observation: Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_AUTHORITY_OBSERVATION' }),
    approval: Object.freeze({ schemaVersion: 1, result: 'AUTHENTICATED_OWNER_APPROVAL' }),
    publisher: Object.freeze({ async publishBySha256() { throw new Error('must not run'); } }),
    issuedAt: '2026-11-22T10:03:00.000Z',
  };
  Object.defineProperty(hostile, 'preparation', { enumerable: true, get() { reads += 1; return {}; } });
  await assert.rejects(() => issueB2PrivateAuthority(hostile));
  assert.equal(reads, 0);

  const value = fixture();
  const observer = createB2AuthorityIssuanceGithubObserver({ fetchImpl: value.fetchImpl,
    githubToken: 'github-token-not-retained', repository: REPOSITORY, workflowPath: WORKFLOW,
    apiOrigin: 'https://api.github.com' });
  let coercions = 0;
  await assert.rejects(() => observer.authenticateObservation({
    runId: { toString() { coercions += 1; return OBSERVATION_RUN; } }, runAttempt: 1,
    approvedSha: SHA, approvedTreeSha: TREE, expectedObservationSha256: value.observed.observationSha256,
  }));
  assert.equal(coercions, 0);
});
