import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { authenticateArchivedB2PersistentOwnerDecision, createB2AuthorityIssuanceGithubObserver,
  createB2ReleaseConsentControl, signB2PersistentOwnerDecision } from '../../scripts/nelyon-private-authority-issuer.mjs';
import { captureReviewedB2FunctionReadback, createB2ReleaseEvidenceRenewal } from '../../scripts/nelyon-production-snapshot-adapter.mjs';
import { canonicalJson } from '../../scripts/nelyon-production-release.mjs';
import { runB2ExplicitConnection } from '../../scripts/nelyon-b2-explicit-connection.mjs';
import { createLockedB2JournalTransport } from './nelyonB2LockedJournalTransport.mjs';

const runtime = 'supabase/edge-runtime@sha256:fded42ff725708990b1a0803633c2659453259d075c4bec6b4d01dfb82dc055e';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function compilePackage({ read, docker, scratch }) {
  const sourceRoot = join(scratch, 'v2-edge-source');
  const outputRoot = join(scratch, 'v2-edge-output');
  const paths = ['ai-handoff/index.ts', 'ai-handoff/core.ts', '_shared/r2.ts'];
  for (const path of paths) {
    const directory = path.slice(0, path.lastIndexOf('/'));
    mkdirSync(join(sourceRoot, directory), { recursive: true });
    writeFileSync(join(sourceRoot, path), read('supabase/functions/' + path));
  }
  mkdirSync(outputRoot);
  const containerUser = process.platform === 'win32' ? '1000:1000' : `${process.getuid()}:${process.getgid()}`;
  const command = ['run', '--pull=never', '--rm', '--platform=linux/amd64', '--workdir', '/reviewed',
    '--user', containerUser, '--env', 'HOME=/proof', '--env', 'DENO_DIR=/proof/deno-cache',
    '--mount', `type=bind,src=${sourceRoot},dst=/reviewed,readonly`,
    '--mount', `type=bind,src=${outputRoot},dst=/proof`];
  docker([...command, runtime, 'bundle', '--entrypoint', '/reviewed/ai-handoff/index.ts', '--output', '/proof/edge.eszip']);
  const eszip = readFileSync(join(outputRoot, 'edge.eszip'));
  assert.match(eszip.subarray(0, 8).toString(), /^ESZIP2/u);
  const packageBytes = Buffer.concat([Buffer.from('EZBR'), brotliCompressSync(eszip,
    { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } })]);
  writeFileSync(join(outputRoot, 'deployed.ezbr'), packageBytes);
  const readback = readFileSync(join(outputRoot, 'deployed.ezbr'));
  assert.equal(sha256(readback), sha256(packageBytes));
  const recoveredEszip = brotliDecompressSync(readback.subarray(4));
  assert.ok(recoveredEszip.equals(eszip));
  writeFileSync(join(outputRoot, 'recovered.eszip'), recoveredEszip);
  // The runtime extracts emitted JavaScript. Compare it with a second build
  // from immutable Git inputs and retain the original TypeScript separately.
  docker([...command, runtime, 'bundle', '--entrypoint', '/reviewed/ai-handoff/index.ts', '--output', '/proof/reference.eszip']);
  for (const build of ['recovered', 'reference']) {
    // Match the CLI layout so shared modules go alongside the function.
    docker([...command, '--network=none', runtime, 'unbundle', '--eszip', `/proof/${build}.eszip`,
      '--output', `/proof/${build}-source/ai-handoff`]);
  }
  const unpacked = join(outputRoot, 'recovered-source');
  const extracted = readdirSync(unpacked, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => relative(unpacked, join(entry.parentPath, entry.name)).replaceAll(sep, '/'));
  const files = paths.map(path => {
    const matches = extracted.filter(file => file === path);
    assert.equal(matches.length, 1,
      'real ESZIP must contain exactly one reviewed ' + path + ' (reported paths: ' + extracted.slice(0, 12).join(', ') + ')');
    const emitted = readFileSync(join(unpacked, matches[0]));
    assert.ok(emitted.length > 0);
    assert.equal(sha256(emitted), sha256(readFileSync(join(outputRoot, 'reference-source', path))),
      'recovered module differs from the independently compiled Git source: ' + path);
    const sourcePath = 'supabase/functions/' + path;
    return { path: sourcePath, bytes: read(sourcePath) };
  });
  return { packageBytes: readback, files };
}

/** Approvals, provider identity and control-plane transport are fixtures. The
 * migration/queries and ESZIP creation/extraction run on real isolated engines. */
export async function proveB2V2DisposableRecovery({ material, applyMigration, readMigration, read, docker, scratch }) {
  const { scope, releaseId } = material;
  const { schemaVersion, kind, owner, branch, operations, ...materialInput } = scope;
  const reviewRun = '99901';
  const environmentId = '99902';
  const reviewer = { login: owner, id: 99903 };
  const dispatcherId = '99904';
  const environment = { name: 'nelyon-release-owner-consent', id: Number(environmentId) };
  const completed = { status: 'completed', conclusion: 'success', head_sha: scope.reviewedSourceSha, run_attempt: 1 };
  const apiResponses = new Map([
    ['', { owner: reviewer }],
    ['/environments/' + environment.name, { ...environment, can_admins_bypass: false,
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
      protection_rules: [{ type: 'required_reviewers', prevent_self_review: true, reviewers: [{ type: 'User', reviewer }] }] }],
    ['/environments/' + environment.name + '/deployment-branch-policies',
      { total_count: 1, branch_policies: [{ name: 'main', type: 'branch' }] }],
    ['/actions/runs/' + reviewRun, { ...completed, id: Number(reviewRun), event: 'workflow_dispatch', head_branch: 'main',
      path: scope.workflowPath, repository: { full_name: scope.repository }, actor: { id: Number(dispatcherId) },
      triggering_actor: { id: Number(dispatcherId) },
      display_title: 'Nelyon B2 consent | approve | ' + releaseId, updated_at: '2026-12-01T04:00:00Z' }],
    ['/actions/runs/' + reviewRun + '/attempts/1/jobs', { total_count: 1, jobs: [
      { ...completed, id: 99905, run_id: Number(reviewRun), name: 'Record persistent B2 owner consent' }] }],
    ['/actions/runs/' + reviewRun + '/approvals', [{ user: reviewer, state: 'approved', environments: [environment],
      comment: 'NELYON_RELEASE_V2_APPROVE ' + releaseId }]],
    ['/git/commits/' + scope.reviewedSourceSha, { sha: scope.reviewedSourceSha, tree: { sha: scope.reviewedSourceTreeSha } }],
  ]);
  let githubAvailable = true;
  let githubReads = 0;
  const observer = createB2AuthorityIssuanceGithubObserver({ repository: scope.repository, workflowPath: scope.workflowPath,
    apiOrigin: 'https://api.github.com', githubToken: 'disposable-only', fetchImpl: async (url, init) => {
      assert.equal(githubAvailable, true, 'cold recovery must not re-read the historical GitHub run');
      githubReads += 1;
      assert.equal(init.method, 'GET');
      const value = apiResponses.get(new URL(url).pathname.slice(('/repos/' + scope.repository).length));
      return value === undefined ? new Response(null, { status: 404 }) : Response.json(value);
    } });
  const approval = await observer.authenticatePersistentOwnerDecision({ materialInput, runId: reviewRun,
    environmentId, dispatcherId, decision: 'approve' })
    .catch(error => { throw new Error('Disposable owner review rejected', { cause: error }); });
  const ownerPair = generateKeyPairSync('ed25519');
  const ownerPrivateKey = ownerPair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const ownerPublicKey = ownerPair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const ownerEvidence = signB2PersistentOwnerDecision(approval, ownerPrivateKey);
  const ownerEvidenceSha256 = sha256(ownerEvidence);
  const initialGithubReads = githubReads;
  githubAvailable = false;
  let time = Date.parse('2026-12-01T08:00:00.000Z');
  const now = () => new Date(time).toISOString();
  const journal = createLockedB2JournalTransport();
  let freshBackupReads = 0;
  const renewalConfig = { releaseId, approvedSha: scope.reviewedSourceSha, approvedTreeSha: scope.reviewedSourceTreeSha,
    repository: scope.repository, token: 'disposable-only', now,
    backupPolicy: { required_status: 'COMPLETED', require_physical: true, max_age_seconds: 86_400 },
    fetchImpl: async (url, init) => {
      const key = 'a'.repeat(64);
      if (url.pathname.endsWith('/database/backups')) {
        freshBackupReads++;
        return Response.json({ backups: [{ id: 'disposable-backup',
          inserted_at: new Date(time - 30_000).toISOString(), status: 'COMPLETED', is_physical_backup: true }] });
      }
      if (url.pathname.endsWith('/secrets')) return Response.json([{ name: 'CALL_DISPATCH_SECRET', value: key }]);
      assert.ok(url.pathname.endsWith('/database/query'));
      const nonce = Buffer.from(JSON.parse(init.body).parameters[0], 'hex');
      const hmac_tag = createHmac('sha256', Buffer.from(key, 'hex')).update(nonce).digest('hex');
      return Response.json([{ snapshot: { schema_version: 1, complete: true, hmac_tag } }], { status: 201 });
    } };
  const hashes = new Map();
  const migrationSha = sha256(canonicalJson({ migration: material.manifest.migration, installed: true }));
  const deployedPackage = join(scratch, 'deployed-version-1.ezbr');
  let packagedEdge;
  const verifyEffect = async ({ stage }) => {
    if (stage === 'migrations') return readMigration() ? migrationSha : null;
    if (stage !== 'function:ai-handoff') return hashes.get(stage) ?? null;
    if (!existsSync(deployedPackage)) return null;
    const digest = sha256(readFileSync(deployedPackage));
    const name = 'ai-handoff';
    const id = '01010101-0202-0303-0404-050505050505';
    const version = 1;
    const prefix = `/tmp/user_fn_${scope.projectRef}_${id}_${version}/source/`;
    const entrypoint = 'supabase/functions/ai-handoff/index.ts';
    const source_files = packagedEdge.files.map(({ path, bytes }) => ({ path, sha256: sha256(bytes) }))
      .sort((left, right) => left.path.localeCompare(right.path));
    const source = { entrypoint, import_map: null, source_files };
    const contract = { ...source, name, verify_jwt: false, source_sha256: sha256(canonicalJson(source)) };
    const reviewedFunction = material.manifest.functions.find(item => item.name === name);
    assert.equal(contract.source_sha256, reviewedFunction.source_sha256);
    const inventoryRow = { id, slug: name, version, status: 'ACTIVE', ezbr_sha256: digest,
      verify_jwt: false, import_map: false, entrypoint_path: prefix + entrypoint };
    const output = await captureReviewedB2FunctionReadback({ contract, inventoryRow, token: 'disposable-only',
      expectedVersion: version,
      readArchive: async () => ({ bytes: readFileSync(deployedPackage), encoding: 'identity' }),
      fetchImpl: async url => {
        if (!url.pathname.endsWith('/body')) return Response.json(inventoryRow);
        const form = new FormData();
        for (const { path, bytes } of packagedEdge.files) {
          form.append('file', new Blob([bytes]), prefix + path);
        }
        return new Response(form);
      } });
    assert.equal(output.version, version);
    return { postStateSha256: output.providerPackageSha256,
      providerReceiptSha256: sha256(canonicalJson(output)) };
  };
  const open = () => createB2ReleaseConsentControl(journal.makeStore(), { now, verifyEffect });
  const authenticateEvidence = bytes => authenticateArchivedB2PersistentOwnerDecision({
    bytes, materialInput, dispatcherId, environmentId, runId: reviewRun, decision: 'approve',
    publicKeyDerBase64: ownerPublicKey,
  });
  const authenticateFromJournal = async control => {
    const reference = await control.readApprovalReference(materialInput);
    assert.deepEqual({ runId: reference.runId, environmentId: reference.environmentId, decision: reference.decision },
      { runId: reviewRun, environmentId, decision: 'approve' });
    const bytes = Buffer.from(reference.evidence, 'base64');
    assert.equal(sha256(bytes), ownerEvidenceSha256);
    return authenticateEvidence(bytes);
  };
  const first = open();
  await first.record(approval, ownerEvidence)
    .catch(error => { throw new Error('Disposable journal registration rejected', { cause: error }); });
  let applies = 0;
  const input = (stage, expectedPostStateSha256, runId = '99906') =>
    ({ stage, runId, runAttempt: 1, minimumValidityMs: 30_000, expectedPostStateSha256 });
  const renewal = createB2ReleaseEvidenceRenewal(renewalConfig);
  for (const stage of ['plan', 'gate', 'authority']) {
    const digest = sha256(stage + releaseId);
    const checkpoint = await first.executeStage(approval, input(stage, digest), renewal,
      () => hashes.set(stage, digest)).catch(error => { throw new Error('Disposable ' + stage + ' rejected', { cause: error }); });
    assert.equal(checkpoint.status, 'VERIFIED');
  }
  await assert.rejects(first.executeMigrationStage(approval, input('migrations', migrationSha), renewal,
    async (permit, dispatch) => {
      const projectRef = scope.projectRef;
      const pooler = 'aws-0-us-east-1.pooler.supabase.com';
      const dsn = `postgresql://postgres.${projectRef}:[YOUR-PASSWORD]@${pooler}:6543/postgres`;
      const verifyMutation = async ({ minimumValidityMs }) => {
        assert.equal(readMigration(), false, 'the disposable migration must remain unchanged before dispatch');
        await first.verifyActiveReservation(permit, renewal, minimumValidityMs);
      };
      const dispatchApply = (prepareLaunch, { minimumValidityMs }) => dispatch(async () => {
        await first.verifyActiveReservation(permit, renewal, minimumValidityMs);
        const launch = await prepareLaunch();
        return async () => {
          const result = await launch();
          journal.setLockAvailable(false);
          return result;
        };
      });
      await runB2ExplicitConnection({ phase: 'apply', projectRef, host: `db.${projectRef}.supabase.co`,
        token: 'disposable-only', cwd: scratch, manifest: material.manifest, clock: () => time,
        verifyContext: async () => ({ cliVersion: '2.120.0', effectiveConfigVerified: true }),
        verifyMutation, dispatchApply,
        request: async ({ method, url }) => {
          if (method === 'GET' && url.endsWith('/config/database/pooler')) {
            return [{ database_type: 'PRIMARY', db_user: `postgres.${projectRef}`, db_host: pooler,
              db_port: 6543, db_name: 'postgres', pool_mode: 'transaction', connection_string: dsn }];
          }
          assert.equal(method, 'POST');
          assert.ok(url.endsWith('/cli/login-role'));
          return { role: 'cli_login_postgres', password: 'disposable-only-credential', ttl_seconds: 300 };
        },
        execute: async ({ args }) => {
          if (args[1] === 'query') return { exitCode: 0, stdout: '[{"ok":true}]' };
          assert.equal(args[1], 'push');
          applies++;
          applyMigration();
          return { exitCode: 0, stdout: '' };
        },
      });
    }), /provider rejected/u);
  assert.equal(applies, 1);
  let blockedMigrationLaunches = 0;
  await assert.rejects(open().executeMigrationStage(authenticateEvidence(ownerEvidence),
    input('migrations', migrationSha, '99907'), renewal,
    async () => { blockedMigrationLaunches += 1; }), /provider rejected/u);
  assert.equal(blockedMigrationLaunches, 0, 'lock loss must block before another disposable migration launch');
  time += 3 * 3_600_000;
  journal.setLockAvailable(true);
  const next = open();
  const verifiedApproval = await authenticateFromJournal(next);
  const restartedRenewal = createB2ReleaseEvidenceRenewal(renewalConfig);
  assert.equal((await next.executeMigrationStage(verifiedApproval, input('migrations', migrationSha, '99908'),
    restartedRenewal, async () => assert.fail('the physical migration must not be replayed'))).status, 'VERIFIED');
  assert.equal(applies, 1);
  packagedEdge = compilePackage({ read, docker, scratch });
  const packageSha256 = sha256(packagedEdge.packageBytes);
  const edge = input('function:ai-handoff', packageSha256, '99907');
  let edgeWrites = 0;
  await assert.rejects(next.executeStage(verifiedApproval, edge, restartedRenewal, async permit => {
    await next.verifyActiveDispatch(permit, restartedRenewal);
    writeFileSync(deployedPackage, packagedEdge.packageBytes, { flag: 'wx' });
    edgeWrites += 1;
    journal.setLockAvailable(false);
  }), /provider rejected/u);
  await assert.rejects(open().executeStage(authenticateEvidence(ownerEvidence), { ...edge, runId: '99909' },
    restartedRenewal, () => assert.fail('lock loss must block another Edge write')), /provider rejected/u);
  journal.setLockAvailable(true);
  const edgeRecovery = open();
  const recoveredEdge = await edgeRecovery.executeStage(await authenticateFromJournal(edgeRecovery),
    { ...edge, runId: '99910' }, restartedRenewal,
    () => assert.fail('the Edge package must not be written twice'));
  assert.equal(edgeWrites, 1);
  assert.equal(recoveredEdge.status, 'VERIFIED');
  assert.equal(Object.isFrozen(recoveredEdge), true);
  assert.match(recoveredEdge.providerReceiptSha256, /^[0-9a-f]{64}$/u);
  assert.equal(githubReads, initialGithubReads, 'cold recovery must use signed journal evidence without GitHub history');
  assert.equal(freshBackupReads, 2, 'expired evidence was renewed without another review');
  return { releaseId, applies, edgeWrites, approvals: 1, freshBackupReads, packageSha256,
    providerReceiptSha256: recoveredEdge.providerReceiptSha256, ownerEvidenceSha256,
    journalRevisions: journal.entries.size, hostedVersionObserved: false };
}
