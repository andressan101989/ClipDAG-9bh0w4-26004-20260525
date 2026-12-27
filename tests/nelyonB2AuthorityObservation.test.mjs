import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { brotliCompressSync, constants } from 'node:zlib';
import {
  B2_VAULT_EDGE_PARITY_SQL,
  assertReadOnlySql,
  captureB2AuthorityObservation,
  captureReviewedB2FunctionReadback,
  createB2ReleaseEvidenceRenewal,
  normalizeB2EdgeSecretDigestInventory,
  readSnapshotDiagnostic,
  selectRecentCompletedBackup,
  verifyB2AuthorityObservation,
} from '../scripts/nelyon-production-snapshot-adapter.mjs';
import { canonicalJson, CREATOR_STUDIO_PROFILE } from '../scripts/nelyon-production-release.mjs';

const PROJECT_REF = 'aewwdlvbwpczqyvkwvvj';
const REPOSITORY = 'andressan101989/ClipDAG-9bh0w4-26004-20260525';
const SHA = '1'.repeat(40);
const TREE = '2'.repeat(40);
const STARTED = '2026-11-22T09:00:00.000Z';
const COMPLETED = '2026-11-22T09:00:02.000Z';
const NONCE = Buffer.alloc(32, 0xa5);
const SECRET = 'observer synthetic secret';
const EDGE_DIGEST = createHash('sha256').update(Buffer.from(SECRET, 'utf8')).digest('hex');
const TAG = createHmac('sha256', Buffer.from(EDGE_DIGEST, 'hex')).update(NONCE).digest('hex');
const BACKUP_POLICY = Object.freeze({ required_status: 'COMPLETED', require_physical: true, max_age_seconds: 86_400 });

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function edgeRows(value = EDGE_DIGEST, unrelatedValue = 'f'.repeat(64)) {
  return [
    { name: 'CALL_DISPATCH_SECRET', value, updated_at: '2026-11-22T08:59:00.000Z' },
    { name: 'UNRELATED_SECRET', value: unrelatedValue, updated_at: '2026-11-22T08:58:00.000Z' },
  ];
}

function backupRows() {
  return { backups: [
    { id: 'old', inserted_at: '2026-11-22T08:00:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
    { id: 'latest', inserted_at: '2026-11-22T08:55:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
  ] };
}

const EXISTING_B2_EDGE_FUNCTIONS = [
  'ai-handoff',
  'cleanup-stale-media-uploads',
  'content-safety-scan',
  'create-media-upload',
  'finalize-media-upload',
  'get-media-url',
  'video-semantic-index',
];

function functionRows() {
  return [...EXISTING_B2_EDGE_FUNCTIONS, ...Array.from({ length: 27 }, (_, index) => `existing-${String(index).padStart(2, '0')}`)]
    .map((slug, index) => ({
      slug,
      status: 'ACTIVE',
      version: index + 1,
      verify_jwt: ['content-safety-scan', 'create-media-upload', 'finalize-media-upload', 'get-media-url', 'video-semantic-index']
        .includes(slug),
      ezbr_sha256: createHash('sha256').update(slug).digest('hex'),
    }));
}

function advisorRows() {
  return { lints: [{
    name: 'auth_mfa',
    level: 'WARN',
    facing: 'EXTERNAL',
    categories: ['SECURITY'],
    metadata: { type: 'auth', entity: 'mfa' },
  }] };
}

function captureOptions(overrides = {}) {
  const times = [STARTED, COMPLETED];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ init, path: `${url.pathname}${url.search}` });
    if (url.pathname.endsWith('/database/backups')) return response(backupRows());
    if (url.pathname.endsWith('/functions')) return response(functionRows());
    if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
    if (url.pathname.endsWith('/secrets')) return response(edgeRows());
    if (url.pathname.endsWith('/database/query')) {
      const payload = JSON.parse(init.body);
      assert.deepEqual(Object.keys(payload).sort(), ['parameters', 'query', 'read_only']);
      assert.equal(payload.query, B2_VAULT_EDGE_PARITY_SQL);
      assert.deepEqual(payload.parameters, [NONCE.toString('hex')]);
      assert.equal(payload.read_only, false);
      return response([{ snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } }], 201);
    }
    throw new Error('unexpected request');
  };
  return {
    approvedSha: SHA,
    approvedTreeSha: TREE,
    backupPolicy: BACKUP_POLICY,
    fetchImpl,
    now: () => times.shift(),
    randomBytesImpl: size => { assert.equal(size, 32); return Buffer.from(NONCE); },
    repository: REPOSITORY,
    token: 'synthetic-token-never-retained',
    ...overrides,
    calls,
  };
}

test('Creator Studio observes the installed scheduler, but never admits a pre-existing playback deployment', async () => {
  const observe = slugs => {
    const options = captureOptions({ profile: CREATOR_STUDIO_PROFILE });
    const original = options.fetchImpl;
    options.fetchImpl = (url, init) => url.pathname.endsWith('/functions')
      ? response([...functionRows(), ...slugs.map(slug => ({ ...functionRows()[0], slug }))])
      : original(url, init);
    return captureB2AuthorityObservation(options);
  };
  const worker = 'process-scheduled-publications';
  const reward = 'process_dag_reward';
  const observation = await observe([worker, reward]);
  const reordered = await observe([reward, worker]);
  assert.deepEqual(reordered.functionInventory, observation.functionInventory);
  await assert.rejects(observe([worker, reward, reward]));
  assert.equal(verifyB2AuthorityObservation(observation, CREATOR_STUDIO_PROFILE).functionInventory.count, 36);
  assert.throws(() => verifyB2AuthorityObservation(observation));
  assert.throws(() => verifyB2AuthorityObservation(observation, 'unknown'));
  await assert.rejects(observe([]));
  await assert.rejects(observe([worker, 'get-published-reel-playback']));
});

async function rejectsWithoutSensitiveSurface(options) {
  await assert.rejects(() => captureB2AuthorityObservation(options), error => {
    const surfaces = [String(error), error?.stack ?? '', JSON.stringify(error)];
    for (const surface of surfaces) {
      for (const forbidden of ['synthetic-token-never-retained', EDGE_DIGEST, TAG, SECRET]) {
        assert.equal(surface.includes(forbidden), false, forbidden);
      }
    }
    return true;
  });
}

test('fixed Vault parity SQL is read-only and returns no Vault value or digest', () => {
  assert.equal(assertReadOnlySql(B2_VAULT_EDGE_PARITY_SQL), true);
  assert.match(B2_VAULT_EDGE_PARITY_SQL, /vault\.decrypted_secrets/u);
  assert.match(B2_VAULT_EDGE_PARITY_SQL, /call_dispatch_secret/u);
  assert.doesNotMatch(B2_VAULT_EDGE_PARITY_SQL, /jsonb_build_object\([^)]*decrypted_secret/isu);
});

test('strict Edge secret inventory accepts only exact documented rows and detaches digest bytes', () => {
  const rows = edgeRows();
  const normalized = normalizeB2EdgeSecretDigestInventory(rows);
  const expected = Buffer.from(EDGE_DIGEST, 'hex');
  assert.equal(normalized.targetName, 'CALL_DISPATCH_SECRET');
  assert.equal(normalized.targetDigest.equals(expected), true);
  assert.notStrictEqual(normalized.targetDigest, expected);
  assert.equal(Object.hasOwn(normalized, 'records'), false);
  assert.equal(rows.every(row => row.value === ''), true);
  for (const invalid of [
    { secrets: edgeRows() },
    [{ name: 'CALL_DISPATCH_SECRET', value: EDGE_DIGEST, extra: true }],
    [{ name: 'CALL_DISPATCH_SECRET', value: EDGE_DIGEST.toUpperCase() }],
    [{ name: 'CALL_DISPATCH_SECRET', value: 'f'.repeat(63) }],
    [...edgeRows(), ...edgeRows()],
    [{ name: 'OTHER', value: EDGE_DIGEST }],
    [{ name: 'CALL_DISPATCH_SECRET', value: EDGE_DIGEST, updated_at: 'not-a-time' }],
  ]) assert.throws(() => normalizeB2EdgeSecretDigestInventory(invalid));
  const duplicateRows = [...edgeRows(), ...edgeRows()];
  assert.throws(() => normalizeB2EdgeSecretDigestInventory(duplicateRows));
  assert.equal(duplicateRows.every(row => row.value === ''), true);
  normalized.dispose();
  assert.equal(normalized.targetDigest.every(byte => byte === 0), true);
});

test('authority observation captures strict Advisor facts and current Edge inventory in addition to backup and parity', async () => {
  const options = captureOptions();
  const observation = await captureB2AuthorityObservation(options);
  assert.deepEqual(options.calls.map(call => call.path), [
    `/v1/projects/${PROJECT_REF}/database/backups`,
    `/v1/projects/${PROJECT_REF}/functions`,
    `/v1/projects/${PROJECT_REF}/advisors/security`,
    `/v1/projects/${PROJECT_REF}/secrets`,
    `/v1/projects/${PROJECT_REF}/database/query`,
    `/v1/projects/${PROJECT_REF}/secrets`,
  ]);
  assert.equal(observation.kind, 'nelyon-b2-authority-observation-v1');
  assert.equal(observation.startedAt, STARTED);
  assert.equal(observation.completedObservedAt, COMPLETED);
  assert.equal(observation.backup.status, 'COMPLETED');
  assert.equal(observation.backup.insertedAt, '2026-11-22T08:55:00.000Z');
  assert.equal(observation.backup.evidenceSha256,
    '6b278832308faca2b20f53a91b2d7c943d1821508cb4e5e986dbe698adccd3df');
  assert.equal(observation.backup.completedObservedAt, COMPLETED);
  assert.equal(observation.vaultEdgeParity.schemaVersion, 2);
  assert.equal(observation.vaultEdgeParity.mechanism, 'supabase-vault-edge-nonce-hmac-sha256-v1');
  assert.equal(observation.vaultEdgeParity.result, 'MATCH');
  assert.equal(observation.functionInventory.count, 34);
  assert.equal(observation.functionInventory.items.some(item => item.slug === 'process-scheduled-publications'), false);
  assert.equal(observation.securityAdvisor.baselineItems.length, 1);
  assert.equal(observation.securityAdvisor.findings.length, 1);
  assert.deepEqual(Object.keys(observation.securityAdvisor.findings[0]).sort(), [
    'fingerprint', 'identity', 'objectIdentity', 'objectSha256', 'severity', 'type',
  ]);
  assert.equal(verifyB2AuthorityObservation(observation).observationSha256, observation.observationSha256);
  const serialized = JSON.stringify(observation);
  for (const forbidden of ['synthetic-token', EDGE_DIGEST, TAG, NONCE.toString('hex'), 'hmac_tag', 'response_sha256', 'latest']) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});

test('V2 renews only technical evidence on the same material release after parity and backup expire', async () => {
  let time = Date.parse(COMPLETED);
  let backups = backupRows();
  const releaseId = `nelyon-b2-v2-${'a'.repeat(64)}`;
  const fixture = captureOptions();
  const { calls, ...options } = fixture;
  const renewal = createB2ReleaseEvidenceRenewal({ ...options, releaseId,
    now: () => new Date(time).toISOString(),
    fetchImpl: (url, init) => url.pathname.endsWith('/database/backups')
      ? response(backups) : options.fetchImpl(url, init),
  });
  const first = await renewal.current(10_000);
  assert.equal(first.releaseId, releaseId);
  assert.equal(first.vaultEdgeParity.result, 'MATCH');
  assert.equal(first.backup.status, 'COMPLETED');
  assert.equal(first.validUntil, '2026-11-22T11:00:02.000Z');
  time = Date.parse(first.validUntil) - 3_000;
  assert.strictEqual(await renewal.current(2_000), first);
  const [second, concurrent] = await Promise.all([renewal.current(4_000), renewal.current(4_000)]);
  assert.strictEqual(concurrent, second);
  assert.equal(second.releaseId, first.releaseId);
  assert.equal(second.backup.evidenceSha256, first.backup.evidenceSha256);
  assert.notEqual(second.evidenceSha256, first.evidenceSha256);
  assert.equal(calls.length, 6);
  assert.ok(calls.every(({ path }) => /\/(secrets|database\/query)$/u.test(path)));

  time += 2 * 86_400_000;
  await assert.rejects(renewal.current(0));
  backups = { backups: [{ id: 'renewed', inserted_at: new Date(time - 100_000).toISOString(),
    is_physical_backup: true, status: 'COMPLETED' }] };
  const third = await renewal.current(0);
  assert.notEqual(third.backup.evidenceSha256, first.backup.evidenceSha256);
  assert.equal(third.releaseId, first.releaseId);
  assert.equal(third.approvedSha, SHA);
  assert.equal(third.approvedTreeSha, TREE);
  const encoded = JSON.stringify(third);
  assert.ok([EDGE_DIGEST, TAG, NONCE.toString('hex'), 'synthetic-token'].every(value => !encoded.includes(value)));

  time -= 1;
  await assert.rejects(renewal.current(0));
});

test('V2 recovery verifies real Edge source bytes and metadata rather than trusting a version change', async () => {
  const name = 'process-scheduled-publications';
  const entrypoint = `supabase/functions/${name}/index.ts`;
  const shared = 'supabase/functions/_shared/r2.ts';
  const files = [[entrypoint, 'import "../_shared/r2.ts";\n'], [shared, 'export const fixture = 1;\n']];
  const sha = value => createHash('sha256').update(value).digest('hex');
  const scope = { entrypoint, import_map: null, source_files: files.map(([path, bytes]) => ({ path, sha256: sha(bytes) }))
    .sort((a, b) => a.path.localeCompare(b.path)) };
  const contract = { name, verify_jwt: false, ...scope, source_sha256: sha(canonicalJson(scope)) };
  const metadata = { id: '01010101-0202-0303-0404-050505050505', slug: name, status: 'ACTIVE',
    version: 1, verify_jwt: false, import_map: false, ezbr_sha256: 'a'.repeat(64) };
  const prefix = `/tmp/user_fn_${PROJECT_REF}_${metadata.id}_${metadata.version}/source/`;
  metadata.entrypoint_path = `${prefix}${entrypoint}`;
  function transport({ source = files, ending = metadata } = {}) {
    let calls = 0;
    return async (url, init) => {
      assert.equal(url.origin, 'https://api.supabase.com');
      assert.equal(init.method, 'GET');
      if (url.pathname === `/v1/projects/${PROJECT_REF}/functions/${name}/body`) {
        assert.equal(init.headers.Accept, 'multipart/form-data');
        const form = new FormData();
        for (const [path, bytes] of source) form.append('file', new Blob([bytes]), `${prefix}${path}`);
        return new Response(form);
      }
      assert.equal(url.pathname, `/v1/projects/${PROJECT_REF}/functions/${name}`);
      return response(calls++ === 0 ? metadata : ending);
    };
  }
  const read = (fetchImpl, reviewed = contract) => captureReviewedB2FunctionReadback({ token: 'synthetic-only',
    fetchImpl, contract: reviewed, inventoryRow: metadata });
  const verified = await read(transport());
  assert.equal(verified.sourceSha256, contract.source_sha256);
  assert.equal(verified.providerPackageSha256, metadata.ezbr_sha256);
  assert.equal(verified.version, 1);
  assert.doesNotMatch(JSON.stringify(verified), /fixture = 1|synthetic-only/u);
  for (const source of [files.slice(0, 1), [...files, files[0]], [...files, ['supabase/functions/unreviewed.ts', '1']],
    [files[0], [shared, 'export const fixture = 2;\n']], [files[0], ['../' + shared, files[1][1]]]]) {
    await assert.rejects(read(transport({ source })));
  }
  await assert.rejects(read(transport({ ending: { ...metadata, ezbr_sha256: 'b'.repeat(64) } })));
  await assert.rejects(read(transport(), { ...contract, source_sha256: 'c'.repeat(64) }));
  const archive = Buffer.from('EZBR fixture archive');
  const checkedRow = { ...metadata, ezbr_sha256: sha(archive) };
  const metadataAndSource = transport({ ending: checkedRow });
  const readback = (version, bytes, encoding = 'identity') => captureReviewedB2FunctionReadback({ token: 'synthetic-only',
    fetchImpl: async (url, init) => url.pathname.endsWith('/body') ? metadataAndSource(url, init) : response(checkedRow),
    contract, inventoryRow: checkedRow, expectedVersion: version,
    readArchive: async () => ({ bytes: Buffer.from(bytes), encoding }) });
  assert.equal((await readback(1, archive)).providerPackageSha256, checkedRow.ezbr_sha256);
  assert.equal((await readback(1, archive.subarray(4), 'br')).providerPackageSha256, checkedRow.ezbr_sha256);
  await assert.rejects(() => readback(2, archive), /INVALID_EDGE_SOURCE/u);
  await assert.rejects(() => readback(1, Buffer.from('EZBR divergent archive')), /INVALID_EDGE_SOURCE/u);
  await assert.rejects(() => readback(1, Buffer.from('ESZIP2.3 decompressed archive'), 'br'), /INVALID_EDGE_SOURCE/u);
});

test('V2 Hosted Edge readback binds Deno 2 relative source files to the deployment and its archive', async t => {
  const name = 'process-scheduled-publications';
  const entrypoint = 'supabase/functions/' + name + '/index.ts';
  const relativeEntry = name + '/index.ts';
  const relativeShared = '_shared/r2.ts';
  const files = [[relativeEntry, 'import "../_shared/r2.ts";\n'], [relativeShared, 'export const fixture = 1;\n']];
  const sha = value => createHash('sha256').update(value).digest('hex');
  const scope = { entrypoint, import_map: null,
    source_files: files.map(([path, bytes]) => ({ path: 'supabase/functions/' + path, sha256: sha(bytes) }))
      .sort((left, right) => left.path.localeCompare(right.path)) };
  const contract = { name, verify_jwt: false, ...scope, source_sha256: sha(canonicalJson(scope)) };
  const archive = Buffer.from('EZBR fixture hosted archive');
  const row = { id: '01010101-0202-0303-0404-050505050505', slug: name, status: 'ACTIVE',
    version: 3, verify_jwt: false, import_map: false, ezbr_sha256: sha(archive) };
  const deploymentId = PROJECT_REF + '_' + row.id + '_' + row.version;
  row.entrypoint_path = '/tmp/user_fn_' + deploymentId + '/source/' + entrypoint;
  const metadata = { deployment_id: deploymentId, original_size: 187, compressed_size: archive.length,
    module_count: 2, deno2_entrypoint_path: relativeEntry };
  function read({ meta = [JSON.stringify(metadata)], source = files, version = row.version,
    inventory = row, ending = inventory, rawArchive = archive } = {}) {
    const path = '/v1/projects/' + PROJECT_REF + '/functions/' + name;
    let reads = 0;
    return captureReviewedB2FunctionReadback({ token: 'synthetic-only', contract, inventoryRow: inventory,
      expectedVersion: version, fetchImpl: async (url, options) => {
        assert.equal(url.origin, 'https://api.supabase.com');
        assert.equal(options.method, 'GET');
        if (url.pathname === path + '/body') {
          assert.equal(options.headers.Accept, 'multipart/form-data');
          const form = new FormData();
          for (const value of meta) form.append('metadata', value);
          for (const [file, contents] of source) form.append('file', new Blob([contents]), file);
          return new Response(form);
        }
        assert.equal(url.pathname, path);
        return response(reads++ === 0 ? inventory : ending);
      }, readArchive: async requested => {
        assert.deepEqual(requested, { token: 'synthetic-only', projectRef: PROJECT_REF, name });
        return { bytes: Buffer.from(rawArchive), encoding: 'identity' };
      },
    });
  }
  await t.test('exact deployment identity, source bytes, version and EZBR are accepted', async () => {
    assert.deepEqual(await read(), { name, version: 3, verifyJwt: false,
      sourceSha256: contract.source_sha256, providerPackageSha256: row.ezbr_sha256 });
  });
  await t.test('identity ESZIP is accepted only when the reported lengths and reconstructed EZBR digest agree', async () => {
    const eszip = Buffer.concat([Buffer.from('ESZIP2.3'),
      Buffer.from('export const sample = "A synthetic ESZIP fixture";\n'.repeat(18)).subarray(0, 912)]);
    const compressed = brotliCompressSync(eszip, {
      params: { [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_QUALITY]: 2 },
    });
    const ezbr = Buffer.concat([Buffer.from('EZBR'), compressed]);
    const inventory = { ...row, ezbr_sha256: sha(ezbr) };
    const hosted = { ...metadata, original_size: eszip.length, compressed_size: ezbr.length };
    const proven = { inventory, rawArchive: eszip, meta: [JSON.stringify(hosted)] };
    assert.equal((await read(proven)).providerPackageSha256, inventory.ezbr_sha256);

    const edited = Buffer.from(eszip);
    edited[80] ^= 1;
    await assert.rejects(read({ ...proven, rawArchive: edited }), /INVALID_EDGE_SOURCE/u);
    await assert.rejects(read({ ...proven, inventory: { ...inventory, ezbr_sha256: 'd'.repeat(64) } }), /INVALID_EDGE_SOURCE/u);
    for (const mismatch of [{ original_size: eszip.length + 1 }, { compressed_size: compressed.length }]) {
      await assert.rejects(read({ ...proven, meta: [JSON.stringify({ ...hosted, ...mismatch })] }), /INVALID_EDGE_SOURCE/u);
    }
  });
  await t.test('relative files require one well-formed JSON metadata part', async () => {
    for (const meta of [[], ['not JSON'], [JSON.stringify(metadata), JSON.stringify(metadata)], [
      JSON.stringify({ ...metadata, module_count: undefined }),
    ], [JSON.stringify({ ...metadata, original_size: 0 })], [JSON.stringify({ ...metadata, compressed_size: 2.5 })]]) {
      await assert.rejects(read({ meta }), /INVALID_EDGE_SOURCE/u);
    }
  });
  await t.test('metadata must bind the exact project, deployment UUID, version and entrypoint', async () => {
    for (const altered of [
      { deployment_id: deploymentId.replace(PROJECT_REF, 'x'.repeat(20)) },
      { deployment_id: deploymentId.replace(row.id, '02020202-0202-0303-0404-050505050505') },
      { deployment_id: deploymentId.slice(0, -1) + '4' },
      { deno2_entrypoint_path: '../' + relativeEntry },
      { deno2_entrypoint_path: '_shared/r2.ts' },
    ]) {
      await assert.rejects(read({ meta: [JSON.stringify({ ...metadata, ...altered })] }), /INVALID_EDGE_SOURCE/u);
    }
    await assert.rejects(read({ version: row.version + 1 }), /INVALID_EDGE_SOURCE/u);
    await assert.rejects(read({ ending: { ...row, version: row.version + 1 } }), /INVALID_EDGE_SOURCE/u);
  });
  await t.test('unreviewed paths, traversals, duplicate files and different bytes all fail', async () => {
    for (const source of [
      files.slice(0, 1),
      [...files, files[0]],
      [...files, ['unreviewed.ts', 'export const unreviewed = true;']],
      [files[0], ['../' + relativeShared, files[1][1]]],
      [files[0], ['_shared/../_shared/r2.ts', files[1][1]]],
      [files[0], [relativeShared, 'export const fixture = 2;\n']],
    ]) {
      await assert.rejects(read({ source }), /INVALID_EDGE_SOURCE/u);
    }
    await assert.rejects(read({ rawArchive: Buffer.from('EZBR divergent archive') }), /INVALID_EDGE_SOURCE/u);
  });
});

test('Creator Studio verifies the scheduled worker without a runtime module for its type-only adapter', async () => {
  const name = 'process-scheduled-publications';
  const root = 'supabase/functions/';
  const paths = ['_shared/cors.ts', '_shared/mediaAuth.ts', '_shared/messagePush.ts', '_shared/r2.ts',
    name + '/index.ts', name + '/reelAdapter.ts', name + '/worker.ts'];
  const files = paths.map(path => [path, readFileSync(new URL('../' + root + path, import.meta.url))]);
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const scope = { entrypoint: root + name + '/index.ts', import_map: null,
    source_files: files.map(([path, bytes]) => ({ path: root + path, sha256: sha(bytes) })) };
  const contract = { name, verify_jwt: false, ...scope, source_sha256: sha(canonicalJson(scope)) };
  const typeFile = name + '/reelAdapter.ts';
  const runtime = files.filter(([path]) => path !== typeFile);
  const archive = Buffer.from('ESZIP2.3synthetic provider package for the reviewed scheduler');
  const row = { id: '01010101-0202-0303-0404-050505050505', slug: name, status: 'ACTIVE',
    version: 3, verify_jwt: false, import_map: false, ezbr_sha256: 'a'.repeat(64) };
  const deploymentId = PROJECT_REF + '_' + row.id + '_' + row.version;
  row.entrypoint_path = '/tmp/user_fn_' + deploymentId + '/source/' + scope.entrypoint;
  const metadata = { deployment_id: deploymentId, original_size: archive.length, compressed_size: 42,
    module_count: 6, deno2_entrypoint_path: name + '/index.ts' };
  const read = (source, overrides = {}, second = archive) => captureReviewedB2FunctionReadback({
    token: 'fixture', profile: CREATOR_STUDIO_PROFILE, contract, inventoryRow: row, expectedVersion: 3,
    providerNativeArchiveProof: true, ...overrides,
    fetchImpl: async url => {
      if (!url.pathname.endsWith('/body')) return response(row);
      const form = new FormData();
      form.append('metadata', JSON.stringify(metadata));
      for (const [path, bytes] of source) form.append('file', new Blob([bytes]), path);
      return new Response(form);
    },
    readArchive: async () => ({ encoding: 'identity', bytes: Buffer.from(archive),
      readStoredRepresentation: async () => ({ encoding: 'identity', bytes: Buffer.from(second) }) }),
  });
  const receipt = await read(runtime);
  assert.equal(receipt.sourceSha256, contract.source_sha256);
  assert.equal(receipt.archiveReadback.decodedSha256, sha(archive));
  assert.deepEqual(await read(files), receipt);
  for (const source of [runtime.slice(1), runtime.slice(0, -1), [...runtime, runtime[0]],
    [...runtime, ['other.ts', 'extra']], [...runtime, [typeFile, 'altered']]]) {
    await assert.rejects(read(source), /INVALID_EDGE_SOURCE/u);
  }
  await assert.rejects(read(runtime, { profile: undefined }), /INVALID_EDGE_SOURCE/u);
  await assert.rejects(read(runtime, { providerNativeArchiveProof: false }), /INVALID_EDGE_SOURCE/u);
  await assert.rejects(read(runtime, {}, Buffer.from('ESZIP2.3different bytes')), /INVALID_EDGE_SOURCE/u);
  const altered = structuredClone(scope);
  altered.source_files.find(file => file.path === root + typeFile).sha256 = sha('export const active = true;');
  await assert.rejects(read(runtime, { contract: { name, verify_jwt: false, ...altered,
    source_sha256: sha(canonicalJson(altered)) } }), /INVALID_EDGE_SOURCE/u);
});

test('authority observation ignores unrelated secret rotation and zeroes an injected nonce buffer', async () => {
  let secretReads = 0;
  const injectedNonce = Uint8Array.from(NONCE);
  const options = captureOptions({
    randomBytesImpl: () => injectedNonce,
    fetchImpl: async (url, init) => {
      if (url.pathname.endsWith('/database/backups')) return response(backupRows());
      if (url.pathname.endsWith('/functions')) return response(functionRows());
      if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
      if (url.pathname.endsWith('/secrets')) {
        return response(edgeRows(EDGE_DIGEST, secretReads++ === 0 ? 'e'.repeat(64) : 'f'.repeat(64)));
      }
      const payload = JSON.parse(init.body);
      assert.equal(payload.query, B2_VAULT_EDGE_PARITY_SQL);
      return response([{ snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } }], 201);
    },
  });
  const observation = await captureB2AuthorityObservation(options);
  assert.equal(observation.vaultEdgeParity.result, 'MATCH');
  assert.equal(injectedNonce.every(byte => byte === 0), true);
  assert.equal(JSON.stringify(observation).includes(EDGE_DIGEST), false);
  assert.equal(JSON.stringify(observation).includes(TAG), false);
});

test('authority observation fails closed on parity mismatch, secret rotation and ambiguous Vault results', async () => {
  const mismatch = captureOptions({
    fetchImpl: async (url, init) => {
      if (url.pathname.endsWith('/database/backups')) return response(backupRows());
      if (url.pathname.endsWith('/functions')) return response(functionRows());
      if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
      if (url.pathname.endsWith('/secrets')) return response(edgeRows());
      const payload = JSON.parse(init.body);
      assert.equal(payload.query, B2_VAULT_EDGE_PARITY_SQL);
      return response([{ snapshot: { schema_version: 1, complete: true, hmac_tag: '0'.repeat(64) } }], 201);
    },
  });
  await assert.rejects(() => captureB2AuthorityObservation(mismatch));

  let secretReads = 0;
  const rotation = captureOptions({
    fetchImpl: async (url, init) => {
      if (url.pathname.endsWith('/database/backups')) return response(backupRows());
      if (url.pathname.endsWith('/functions')) return response(functionRows());
      if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
      if (url.pathname.endsWith('/secrets')) return response(edgeRows(secretReads++ === 0 ? EDGE_DIGEST : 'f'.repeat(64)));
      JSON.parse(init.body);
      return response([{ snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } }], 201);
    },
  });
  await assert.rejects(() => captureB2AuthorityObservation(rotation));

  const ambiguous = captureOptions({
    fetchImpl: async (url, init) => {
      if (url.pathname.endsWith('/database/backups')) return response(backupRows());
      if (url.pathname.endsWith('/functions')) return response(functionRows());
      if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
      if (url.pathname.endsWith('/secrets')) return response(edgeRows());
      JSON.parse(init.body);
      return response([{ snapshot: { schema_version: 1, complete: false, hmac_tag: null } }], 201);
    },
  });
  await assert.rejects(() => captureB2AuthorityObservation(ambiguous));

  for (const vaultBody of [[], [
    { snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } },
    { snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } },
  ]]) {
    const invalidCardinality = captureOptions({
      fetchImpl: async (url) => {
        if (url.pathname.endsWith('/database/backups')) return response(backupRows());
        if (url.pathname.endsWith('/functions')) return response(functionRows());
        if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
        if (url.pathname.endsWith('/secrets')) return response(edgeRows());
        return response(vaultBody, 201);
      },
    });
    await rejectsWithoutSensitiveSurface(invalidCardinality);
  }
});

test('authority observation rejects stale, future, absent, duplicate and ambiguous backup candidates', async () => {
  const invalidBackups = [
    { backups: [{ id: 'stale', inserted_at: '2026-11-20T08:00:00.000Z', is_physical_backup: true, status: 'COMPLETED' }] },
    { backups: [{ id: 'future', inserted_at: '2026-11-22T10:00:00.000Z', is_physical_backup: true, status: 'COMPLETED' }] },
    { backups: [] },
    { backups: [
      { id: 'duplicate', inserted_at: '2026-11-22T08:55:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
      { id: 'duplicate', inserted_at: '2026-11-22T08:54:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
    ] },
    { backups: [
      { id: 'ambiguous-a', inserted_at: '2026-11-22T08:55:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
      { id: 'ambiguous-b', inserted_at: '2026-11-22T08:55:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
    ] },
  ];
  for (const backups of invalidBackups) {
    const options = captureOptions({
      fetchImpl: async (url) => {
        if (url.pathname.endsWith('/database/backups')) return response(backups);
        if (url.pathname.endsWith('/functions')) return response(functionRows());
        if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
        if (url.pathname.endsWith('/secrets')) return response(edgeRows());
        return response([{ snapshot: { schema_version: 1, complete: true, hmac_tag: TAG } }], 201);
      },
    });
    await rejectsWithoutSensitiveSurface(options);
  }
});

test('backup selection canonicalizes provider numeric ids and rejects unsafe or colliding identities', () => {
  const numeric = selectRecentCompletedBackup({ backups: [{
    id: 1988056631,
    inserted_at: '2026-11-22T08:55:00.000Z',
    is_physical_backup: true,
    status: 'COMPLETED',
  }] }, COMPLETED, BACKUP_POLICY);
  assert.deepEqual(numeric, {
    id: '1988056631',
    inserted_at: '2026-11-22T08:55:00.000Z',
    is_physical_backup: true,
    status: 'COMPLETED',
  });

  for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => selectRecentCompletedBackup({ backups: [{
      id,
      inserted_at: '2026-11-22T08:55:00.000Z',
      is_physical_backup: true,
      status: 'COMPLETED',
    }] }, COMPLETED, BACKUP_POLICY));
  }

  assert.throws(() => selectRecentCompletedBackup({ backups: [
    { id: 123, inserted_at: '2026-11-22T08:55:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
    { id: '123', inserted_at: '2026-11-22T08:54:00.000Z', is_physical_backup: true, status: 'COMPLETED' },
  ] }, COMPLETED, BACKUP_POLICY));
});

test('sensitive transport rejects auth, redirect, non-JSON and oversized responses without retained evidence', async () => {
  const cases = [
    () => response({ message: `denied ${EDGE_DIGEST}` }, 401),
    () => Response.redirect('https://example.invalid/redirected', 302),
    () => new Response(TAG, { status: 200, headers: { 'content-type': 'text/plain' } }),
    () => new Response('{}', { status: 200, headers: {
      'content-type': 'application/json', 'content-length': String(8 * 1024 * 1024 + 1),
    } }),
  ];
  for (const makeFailure of cases) {
    const options = captureOptions({
      fetchImpl: async url => url.pathname.endsWith('/database/backups') ? response(backupRows()) : makeFailure(),
    });
    await rejectsWithoutSensitiveSurface(options);
  }
});

test('authority observation exposes only a bounded stage/category diagnostic for provider failures', async () => {
  const options = captureOptions({
    fetchImpl: async url => {
      if (url.pathname.endsWith('/database/backups')) {
        return response({ message: `denied ${EDGE_DIGEST}` }, 403);
      }
      throw new Error('provider request order escaped the backup boundary');
    },
  });
  let captured;
  await assert.rejects(() => captureB2AuthorityObservation(options), error => {
    captured = error;
    return true;
  });
  assert.deepEqual(readSnapshotDiagnostic(captured), {
    phase: 'AUTHORITY_OBSERVATION',
    category: 'BACKUP_READ_ACCESS_DENIED',
  });
  const surface = JSON.stringify(readSnapshotDiagnostic(captured));
  for (const forbidden of [EDGE_DIGEST, 'denied', 'database/backups', 'synthetic-token-never-retained']) {
    assert.equal(surface.includes(forbidden), false, forbidden);
  }
});

test('Vault parity uses only the fixed privileged SQL transport and hides provider failures', async () => {
  const paths = [];
  const options = captureOptions({
    fetchImpl: async (url, init) => {
      paths.push(url.pathname);
      if (url.pathname.endsWith('/database/backups')) return response(backupRows());
      if (url.pathname.endsWith('/functions')) return response(functionRows());
      if (url.pathname.endsWith('/advisors/security')) return response(advisorRows());
      if (url.pathname.endsWith('/secrets')) return response(edgeRows());
      if (url.pathname.endsWith('/database/query')) {
        const payload = JSON.parse(init.body);
        assert.deepEqual(Object.keys(payload).sort(), ['parameters', 'query', 'read_only']);
        assert.equal(payload.query, B2_VAULT_EDGE_PARITY_SQL);
        assert.deepEqual(payload.parameters, [NONCE.toString('hex')]);
        assert.equal(payload.read_only, false);
        return response({ message: `permission denied ${EDGE_DIGEST}` }, 400);
      }
      throw new Error('unexpected request');
    },
  });
  let captured;
  await assert.rejects(() => captureB2AuthorityObservation(options), error => {
    captured = error;
    return true;
  });
  assert.equal(paths.some(value => value.endsWith('/database/query/read-only')), false);
  assert.deepEqual(readSnapshotDiagnostic(captured), {
    phase: 'AUTHORITY_OBSERVATION',
    category: 'VAULT_PARITY_READ_INVALID',
  });
  const surface = JSON.stringify(readSnapshotDiagnostic(captured));
  for (const forbidden of [EDGE_DIGEST, 'permission denied', 'database/query', NONCE.toString('hex')]) {
    assert.equal(surface.includes(forbidden), false, forbidden);
  }
});

test('observation verifier rejects stale, value-bearing and digest-mutated evidence', async () => {
  const observation = await captureB2AuthorityObservation(captureOptions());
  for (const invalid of [
    { ...observation, observationSha256: '0'.repeat(64) },
    { ...observation, vaultEdgeParity: { ...observation.vaultEdgeParity, result: 'UNKNOWN' } },
    { ...observation, vaultEdgeParity: { ...observation.vaultEdgeParity, value: EDGE_DIGEST } },
    { ...observation, vaultEdgeParity: { ...observation.vaultEdgeParity, expiresAt: observation.vaultEdgeParity.observedAt } },
    { ...observation, projectRef: 'other-project' },
    { ...observation, functionInventory: { ...observation.functionInventory, count: 33 } },
    { ...observation, functionInventory: { ...observation.functionInventory,
      items: [...observation.functionInventory.items, { ...observation.functionInventory.items[0], slug: 'process-scheduled-publications' }] } },
    { ...observation, securityAdvisor: { ...observation.securityAdvisor,
      findings: [{ ...observation.securityAdvisor.findings[0], value: SECRET }] } },
  ]) assert.throws(() => verifyB2AuthorityObservation(invalid));
});
