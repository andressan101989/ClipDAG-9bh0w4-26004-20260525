import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import YAML from 'yaml';

const workflowUrl = new URL('../.github/workflows/nelyon-b2-oci-authority-validation.yml', import.meta.url);
const source = fs.readFileSync(workflowUrl, 'utf8');
const workflow = YAML.parse(source, { maxAliasCount: 100 });
const jobs = workflow.jobs;

const expectedPaths = [
  '.github/nelyon-web-control-centers-b2-release-descriptor.json',
  '.github/workflows/nelyon-production-release.yml',
  '.github/workflows/nelyon-b2-oci-authority-validation.yml',
  'scripts/nelyon-b2-authority-preparation.mjs',
  'scripts/nelyon-b2-explicit-connection.mjs',
  'scripts/nelyon-b2-hermetic-workspace.mjs',
    'scripts/nelyon-b2-readonly-migration-plan.mjs',
  'scripts/nelyon-b2-source-parity.mjs',
  'scripts/nelyon-private-authority-cli.mjs',
  'scripts/nelyon-private-authority-issuer.mjs',
  'scripts/nelyon-private-authority-provider.mjs',
  'scripts/nelyon-private-authority-runtime.mjs',
  'scripts/nelyon-production-release.mjs',
  'scripts/nelyon-production-snapshot-adapter.mjs',
  'scripts/prove-web-control-centers-b2-disposable.mjs',
  'scripts/prove-web-control-centers-b2-pg-cron-disposable.mjs',
  'supabase/functions/process-scheduled-publications/index.ts',
  'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql',
  'tests/nelyonB2AuthorityEvidenceProof.test.mjs',
  'tests/nelyonB2AuthorityPreparation.test.mjs',
  'tests/nelyonB2AuthorityIssuer.test.mjs',
    'tests/nelyonB2AuthorityObservation.test.mjs',
    'tests/nelyonB2AuthorityObservationWorkflow.test.mjs',
  'tests/nelyonB2ConcreteAdapters.test.mjs',
  'tests/nelyonB2ExplicitConnection.test.mjs',
    'tests/nelyonB2FunctionDeploymentProof.test.mjs',
  'tests/fixtures/nelyonB2ExplicitConnectionClosureCandidate.json',
  'tests/fixtures/nelyonB2LockedJournalTransport.mjs',
  'tests/fixtures/nelyonB2PassiveCronDisposable.mjs',
    'tests/fixtures/nelyonB2V2DisposableRecovery.mjs',
  'tests/nelyonB2HermeticWorkspace.test.mjs',
  'tests/nelyonB2JournalHistory.test.mjs',
  'tests/nelyonB2OciAuthorityValidationWorkflow.test.mjs',
  'tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs',
    'tests/nelyonB2ReadOnlyMigrationPlan.test.mjs',
  'tests/nelyonB2R2AccessProbeWorkflow.test.mjs',
  'tests/nelyonB2ReadOnlyDiagnosticWorkflow.test.mjs',
  'tests/nelyonB2SnapshotRecovery.test.mjs',
  'tests/nelyonSnapshotDiagnostics.test.mjs',
  'tests/nelyonPrivateAuthorityCli.test.mjs',
  'tests/nelyonPrivateAuthorityProvider.test.mjs',
  'tests/nelyonPrivateAuthorityRuntime.test.mjs',
  'tests/nelyonPrivateAuthorityWorkflow.test.mjs',
  'tests/nelyonProductionReleaseGate.test.mjs',
  'tests/nelyonProductionSnapshotAdapter.test.mjs',
  'tests/webControlCentersB2ScheduledPublishing.test.mjs',
  'tests/webControlCentersB2Worker.test.mjs',
  'apps/business-web/package.json',
  'apps/business-web/package-lock.json',
  'apps/business-web/src/main.tsx',
  'apps/business-web/src/creator/**',
  'apps/public-web/src/data/productPages.ts',
  'apps/public-web/src/lib/publicCtas.ts',
  'apps/public-web/src/lib/routeContract.mjs',
  'apps/public-web/tests/routing.test.mjs',
  'apps/web-frontdoor/scripts/assemble.mjs',
  'apps/web-frontdoor/src/worker.mjs',
  'apps/web-frontdoor/tests/assembly.test.mjs',
  'apps/web-frontdoor/tests/worker.test.mjs',
  'shared/publication/**',
  'shared/web-routing/paths.json',
  'services/cloudflareTusUrl.ts',
  'services/publicationDraftService.ts',
  'services/publicationScheduleService.ts',
  'services/publishedReelPlayback.ts',
  'services/reelDraftUploadSession*.ts',
  'app/(tabs)/profile.tsx',
  'app/my-content.tsx',
  'components/feature/VideoCard.native.tsx',
  'components/feature/usePublishedReelMedia.ts',
  'supabase/config.toml',
  'supabase/functions/_shared/premiumStreamSecurity.ts',
  'supabase/functions/_shared/publishedReelPlayback.ts',
  'supabase/functions/cleanup-stale-media-uploads/**',
  'supabase/functions/content-safety-scan/**',
  'supabase/functions/create-stream-upload/**',
  'supabase/functions/get-published-reel-playback/**',
  'supabase/functions/get-stream-playback/**',
  'supabase/functions/process-scheduled-publications/**',
  'supabase/functions/video-semantic-index/**',
  'supabase/migrations/*_web_control_centers_c1_reel_*.sql',
  'supabase/migrations/*_web_control_centers_c2_reel_*.sql',
  'supabase/migrations/*_web_control_centers_signed_reel_*.sql',
  'supabase/migrations/*_web_control_centers_creator_read_compatibility.sql',
  'scripts/prove-web-control-centers-c1-reel-*.mjs',
  'scripts/prove-web-control-centers-c2-*.mjs',
  'scripts/prove-web-control-centers-signed-reel-*.mjs',
  'scripts/web-control-centers-disposable-postgres.mjs',
  'tests/webControlCentersB1Client.test.mjs',
  'tests/webControlCentersB1DraftPublishRuntime.test.mjs',
  'tests/webControlCentersB2Client.test.mjs',
  'tests/webControlCentersC1*.test.mjs',
  'tests/webControlCentersC2*.test.mjs',
  'tests/webControlCentersPublishedReelPlayback.test.mjs',
  'tests/adminContentSafetyAudioF6.test.mjs',
  'tests/algo6L5MultimodalSemanticWorker.test.mjs',
  'tests/creatorPremiumB3EdgeStream.test.mjs',
  'tests/storiesV2SafetyC2AdminStream.test.mjs',
  'tests/fixtures/web-control-centers-c1-*.sql',
  'tests/fixtures/web-control-centers-c2-*.sql',
  'tests/fixtures/web-control-centers-signed-reel-*.sql',
];

const step = (job, name) => {
  const found = job.steps.find(candidate => candidate.name === name);
  assert.ok(found, `missing step: ${name}`);
  return found;
};

test('workflow is PR-only, scoped to the corrective, and read-only', () => {
  assert.deepEqual(Object.keys(workflow.on), ['pull_request']);
  assert.deepEqual(workflow.on.pull_request.branches, ['main']);
  assert.deepEqual(workflow.on.pull_request.paths, expectedPaths);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(jobs), ['docker-oci-index-proof', 'docker-image-config-pg-cron-proof']);

  const { paths, ...event } = workflow.on.pull_request;
  const serialized = JSON.stringify({ ...workflow, on: { pull_request: event } });
  for (const forbidden of [
    /pull_request_target/u,
    /workflow_dispatch/u,
    /\bpush\b/u,
    /\bschedule\b/u,
    /environment/u,
    /secrets\./u,
    /upload-artifact/u,
    /supabase(?!\/(?:edge-runtime@sha256:fded42ff725708990b1a0803633c2659453259d075c4bec6b4d01dfb82dc055e|functions\/|migrations\/|config\.toml))/u,
    /wrangler/u,
    /authority[_ -]issue\b/iu,
    /\bdeploy(?:ment)?\b/iu,
    /\bR2\b/u,
  ]) assert.doesNotMatch(serialized, forbidden);
});

test('each job is independent, pinned to the exact PR head, and uses minimal permissions', () => {
  for (const job of Object.values(jobs)) {
    assert.equal(job['runs-on'], 'ubuntu-24.04');
    assert.deepEqual(job.permissions, { contents: 'read' });
    assert.equal(job.needs, undefined);
    assert.equal(job.environment, undefined);

    const checkout = job.steps.find(candidate => String(candidate.uses ?? '').startsWith('actions/checkout@'));
    const setupNode = job.steps.find(candidate => String(candidate.uses ?? '').startsWith('actions/setup-node@'));
    assert.equal(checkout.uses, 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
    assert.deepEqual(checkout.with, {
      ref: '${{ github.event.pull_request.head.sha }}',
      'persist-credentials': false,
      'fetch-depth': 0,
    });
    assert.equal(setupNode.uses, 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1');
    assert.deepEqual(setupNode.with, { 'node-version': '24.21.0' });
    for (const action of job.steps.filter(candidate => candidate.uses)) {
      assert.match(action.uses, /^[^@]+@[a-f0-9]{40}$/u);
    }

    const head = step(job, 'Verify exact PR head');
    assert.equal(head.shell, 'bash');
    assert.equal(head.env.EXPECTED_SHA, '${{ github.event.pull_request.head.sha }}');
    assert.match(head.run, /git rev-parse HEAD/u);
    assert.match(head.run, /EXPECTED_SHA/u);

    const docker = step(job, 'Verify Docker engine');
    assert.match(docker.run, /mode="\$\(stat -c '%a' \/usr\/bin\/docker\)"/u);
    assert.match(docker.run, /8#\$mode & 8#022/u);
  }
});

test('OCI index proof runs the canonical real-Docker catalog proof and negative contracts', () => {
  const job = jobs['docker-oci-index-proof'];
  const proof = step(job, 'Run real Docker OCI index proof');
  const pull = step(job, 'Pull pinned Edge runtime for the recovery proof');
  assert.equal(pull.run, '/usr/bin/docker pull --platform=linux/amd64 supabase/edge-runtime@sha256:fded42ff725708990b1a0803633c2659453259d075c4bec6b4d01dfb82dc055e');
  assert.equal(pull['timeout-minutes'], 7);
  assert.ok(job.steps.indexOf(pull) < job.steps.indexOf(proof));
  assert.deepEqual(proof.env, {
    CI: 'true',
    NO_COLOR: '1',
    NELYON_B2_DOCKER_BIN: '/usr/bin/docker',
    NELYON_B2_REVIEWED_PROOF: '1',
  });
  assert.match(proof.run, /set -euo pipefail/u);
  assert.match(proof.run, /node scripts\/prove-web-control-centers-b2-disposable\.mjs --authority-evidence/u);
  assert.match(proof.run, /--authority-evidence --catalog-v2 --release-v2-recovery-proof/u);
  assert.match(proof.run, /B2_V2_DISPOSABLE_RECOVERY/u);
  assert.match(proof.run, /B2_POSTGRES_CATALOG_CAPABILITY/u);
  assert.match(proof.run, /grep -Fq/u);
  assert.match(proof.run, /\btee\b/u);
  assert.match(proof.run, /\btrap\b/u);

  const negative = step(job, 'Run fail-closed identity regressions');
  assert.equal(negative.run, 'node --test tests/nelyonB2AuthorityPreparation.test.mjs tests/nelyonB2AuthorityEvidenceProof.test.mjs');
  const ownerApproval = step(job, 'Run owner approval consistency regression');
  assert.equal(ownerApproval.run,
    'node --test --test-name-pattern="owner approval" tests/nelyonB2AuthorityIssuer.test.mjs');
  const install = step(job, 'Install exact dependencies without scripts');
  const pooler = step(job, 'Run protected pooler fallback regressions');
  const health = step(job, 'Run bounded snapshot health regressions');
  const closure = step(job, 'Verify V2 closure contracts');
  assert.equal(install.run, 'npm ci --ignore-scripts --no-audit --no-fund');
  const transport = step(job, 'Run protected provider and probe regressions');
  const issuance = step(job, 'Run protected issuance diagnostics');
  assert.ok(job.steps.indexOf(install) < job.steps.indexOf(pooler));
  assert.ok(job.steps.indexOf(install) < job.steps.indexOf(health));
  assert.equal(health.run,
    'node --test --test-name-pattern="health|B2 pre capture|B2 cron postcheck accepts|protected B2 plan rejects drift" tests/nelyonProductionSnapshotAdapter.test.mjs');
  assert.match(closure.run, /node --test --test-name-pattern="V2 \|B2 cron operation" tests\/nelyonProductionReleaseGate\.test\.mjs tests\/nelyonProductionSnapshotAdapter\.test\.mjs/u);
  assert.match(closure.run, /node --test tests\/webControlCentersB2Worker\.test\.mjs/u);
  assert.equal(step(job, 'Run read-only migration plan contracts').run,
    'node --test tests/nelyonB2ReadOnlyMigrationPlan.test.mjs');
  assert.ok(job.steps.indexOf(pooler) < job.steps.indexOf(transport));
  assert.ok(job.steps.indexOf(transport) < job.steps.indexOf(issuance));
  assert.deepEqual(transport.env, {
    CI: 'true',
    NO_COLOR: '1',
    NELYON_B2_DOCKER_BIN: '/usr/bin/docker',
  });
  assert.equal(transport.run,
    'node --test --test-concurrency=1 tests/nelyonPrivateAuthorityProvider.test.mjs tests/nelyonPrivateAuthorityRuntime.test.mjs tests/nelyonPrivateAuthorityCli.test.mjs tests/nelyonPrivateAuthorityWorkflow.test.mjs tests/nelyonB2R2AccessProbeWorkflow.test.mjs tests/nelyonB2ReadOnlyDiagnosticWorkflow.test.mjs');
  assert.deepEqual(issuance.env, transport.env);
  assert.equal(issuance.run, 'node --test tests/nelyonB2AuthorityIssuer.test.mjs tests/nelyonB2JournalHistory.test.mjs');
  assert.equal(pooler.run,
    'node --test --test-concurrency=1 tests/nelyonB2ConcreteAdapters.test.mjs tests/nelyonB2ExplicitConnection.test.mjs tests/nelyonB2HermeticWorkspace.test.mjs tests/nelyonB2MigrationProofRetention.test.mjs tests/nelyonB2RecoveryProvenanceLoader.test.mjs tests/nelyonB2SnapshotRecovery.test.mjs tests/nelyonB2PrivateRuntimeEndToEnd.test.mjs tests/nelyonSnapshotDiagnostics.test.mjs');
});
test('image config proof runs the canonical real-Docker pg_cron proof and negative contracts', () => {
  const job = jobs['docker-image-config-pg-cron-proof'];
  const proof = step(job, 'Run real Docker image config and pg_cron proof');
  assert.deepEqual(proof.env, {
    CI: 'true',
    NO_COLOR: '1',
    NELYON_B2_DOCKER_BIN: '/usr/bin/docker',
    NELYON_B2_REVIEWED_PROOF: '1',
  });
  assert.match(proof.run, /set -euo pipefail/u);
  assert.match(proof.run, /node scripts\/prove-web-control-centers-b2-pg-cron-disposable\.mjs --authority-evidence/u);
  const passive = step(job, 'Run natural cron and Edge correlation');
  assert.ok(passive.run.includes('/usr/bin/docker pull --platform=linux/amd64 node@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20'));
  assert.match(passive.run,
    /node --test --test-name-pattern="B2 natural cron reaches" tests\/webControlCentersB2ScheduledPublishing\.test\.mjs/u);
  assert.match(proof.run, /B2_REAL_PG_CRON_CAPABILITY/u);
  assert.match(proof.run, /grep -Fq/u);
  assert.match(proof.run, /\btee\b/u);
  assert.match(proof.run, /\btrap\b/u);

  const negative = step(job, 'Run fail-closed identity regressions');
  assert.equal(negative.run, 'node --test tests/nelyonB2AuthorityPreparation.test.mjs tests/nelyonB2AuthorityEvidenceProof.test.mjs');
});

test('Creator Studio regressions run only for the exact relevant PR delta', () => {
  const job = jobs['docker-oci-index-proof'];
  const check = step(job, 'Verify Creator Studio and reel publication changes');
  assert.deepEqual(check.env, { BASE_SHA: '${{ github.event.pull_request.base.sha }}' });
  const creatorPaths = expectedPaths.slice(expectedPaths.indexOf('apps/business-web/package.json'));
  const pathBlock = check.run.match(/creator_paths=\(\n([\s\S]+?)\n\s*\)/u);
  assert.ok(pathBlock, 'missing exact Creator pathspecs');
  const declared = pathBlock[1].trim().split('\n').map(line => line.trim().slice(1, -1));
  assert.deepEqual(declared, creatorPaths);
  assert.match(check.run, /git cat-file -e "\$BASE_SHA\^\{commit\}"/u);
  assert.match(check.run, /if git diff --quiet "\$BASE_SHA\.\.\.HEAD" -- "\$\{creator_paths\[@\]\}"; then/u);
  assert.match(check.run, /test "\$result" -eq 1/u);
  assert.match(check.run, /npm --prefix apps\/business-web ci --ignore-scripts --no-audit --no-fund/u);
  assert.match(check.run, /npm --prefix apps\/public-web ci --ignore-scripts --no-audit --no-fund/u);
  assert.match(check.run, /npm run test -- src\/creator/u);
  assert.match(check.run, /node --test apps\/web-frontdoor\/tests\/worker\.test\.mjs/u);
  assert.ok(check.run.includes('apps/web-frontdoor/tests/assembly.test.mjs'));
  assert.ok(check.run.includes('--test-name-pattern="Creator Studio|Creator web adapter"'));
  for (const testFile of ['nelyonB2Compiler', 'nelyonProductionReleaseGate', 'nelyonProductionSnapshotAdapter', 'nelyonAdminWebProtectedRelease']) {
    assert.ok(check.run.includes('tests/' + testFile + '.test.mjs'));
  }
  assert.match(check.run, /tests\/webControlCentersC1BrowserUpload\.test\.mjs/u);
  assert.match(check.run, /tests\/webControlCentersPublishedReelPlayback\.test\.mjs/u);
  assert.match(check.run, /tests\/adminContentSafetyAudioF6\.test\.mjs/u);
  assert.match(check.run, /tests\/algo6L5MultimodalSemanticWorker\.test\.mjs/u);
  assert.match(check.run, /tests\/creatorPremiumB3EdgeStream\.test\.mjs/u);
  assert.match(check.run, /tests\/storiesV2SafetyC2AdminStream\.test\.mjs/u);
  assert.match(check.run, /node scripts\/prove-web-control-centers-signed-reel-candidate-disposable\.mjs/u);
  assert.match(check.run, /node scripts\/prove-web-control-centers-signed-reel-content-analysis-disposable\.mjs/u);
  assert.doesNotMatch(check.run, /run:deploy|create-project|secrets\./u);
});
