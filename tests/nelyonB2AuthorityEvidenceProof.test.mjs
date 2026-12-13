import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  sanitizeB2ReviewedProofEnvironment,
  resolveB2ReviewedOciArchiveLayer,
  verifyB2ReviewedOciArchiveLayerBytes,
  verifyB2ReviewedOciDockerManifestRecord,
  verifyB2ReviewedOciLayerIdentity,
  readB2DisposableProofMigration,
  B2_V1_MIGRATION_SHA256,
  runB2ReviewedAuthorityEvidenceProofs,
} from '../scripts/nelyon-b2-authority-preparation.mjs';

const hash = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;

const catalogProof = readFileSync(new URL('../scripts/prove-web-control-centers-b2-disposable.mjs', import.meta.url), 'utf8');
const cronProof = readFileSync(new URL('../scripts/prove-web-control-centers-b2-pg-cron-disposable.mjs', import.meta.url), 'utf8');
const preparation = readFileSync(new URL('../scripts/nelyon-b2-authority-preparation.mjs', import.meta.url), 'utf8');
const trustedDockerBin = process.platform === 'win32'
  ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
  : '/usr/bin/docker';
const reviewedImageIndexDigest = 'sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453';
const reviewedAmd64ManifestDigest = 'sha256:b021e96054128399f84f24e39d29c21ee7c7169515e5d9e4e99ff15d5043d1d8';
const reviewedImageId = 'sha256:2d3ac69ad5c95d81458cc93a6cc6c31a98dfa00cd28f88a0a9358d315e1c357a';
const reviewedImage = `public.ecr.aws/supabase/postgres@${reviewedImageIndexDigest}`;

test('reviewed OCI index, amd64 manifest and image config remain distinct immutable identities', () => {
  assert.notEqual(reviewedImageIndexDigest, reviewedAmd64ManifestDigest);
  assert.notEqual(reviewedAmd64ManifestDigest, reviewedImageId);
  assert.notEqual(reviewedImageIndexDigest, reviewedImageId);
  assert.match(reviewedImage, new RegExp(`${reviewedImageIndexDigest}$`, 'u'));
  assert.match(reviewedAmd64ManifestDigest, /^sha256:[0-9a-f]{64}$/u);
  assert.match(reviewedImageId, /^sha256:[0-9a-f]{64}$/u);
  assert.match(preparation, /imageMetadata\.Os !== 'linux'.*imageMetadata\.Architecture !== 'amd64'/su);
  assert.match(preparation, /RepoDigests\.includes\(REVIEWED_POSTGRES_IMAGE\)/u);
  assert.match(preparation, /input\.archiveFormat === 'oci'/u);
  assert.match(preparation, /input\.archiveFormat === 'oci-platform'/u);
  assert.match(preparation, /input\.archiveFormat === 'docker-legacy'/u);
  assert.match(preparation, /const diffIds = config\.rootfs\?\.diff_ids/u);
  assert.match(preparation, /imageMetadata\.RootFS\.Layers.*diffIds/su);
  assert.match(preparation, /platformManifest\.config\.digest !== REVIEWED_POSTGRES_IMAGE_ID/u);
  assert.match(preparation, /bytes\.length !== expectedBytes.*sha256\(bytes\).*expectedDigest/su);
  assert.doesNotMatch(preparation, /imageMetadata\.Descriptor/u,
    'classic Docker stores do not expose Descriptor and must remain supported');
});

test('portable OCI archive readers bind the local manifest and every referenced layer', () => {
  assert.match(preparation,
    /input\.archiveFormat === 'oci-platform'[\s\S]*exactReviewedJsonBytes\(\s*input\.platformManifestJson,\s*layoutDescriptor\.digest,\s*layoutDescriptor\.size/su,
  'a Docker-local OCI manifest must be verified against its own layout descriptor');
  for (const proof of [catalogProof, cronProof]) {
    assert.match(proof, /imageLayoutVersion\s*!==\s*'1\.0\.0'/u,
      'oci-layout must be parsed and version checked');
    assert.match(proof,
      /const layoutManifestPath\s*=\s*`blobs\/sha256\/\$\{layoutDescriptor\.digest\.slice\(7\)\}`/u,
    'the local manifest path must come from the verified layout descriptor');
    assert.match(proof, /const verifyArchiveBlob\s*=\s*descriptor\s*=>/u,
      'archive descriptors must be checked against exact blob bytes');
    assert.match(proof,
      /const verifyArchiveBlobStream\s*=\s*layerInput\s*=>\s*\{\s*const selection\s*=\s*resolveB2ReviewedOciArchiveLayer\(layerInput\)/u,
    'streaming must resolve the exact local archive layer');
    assert.match(proof,
      /const dockerManifestJson\s*=\s*readEntry\('manifest\.json'\)[\s\S]*await verifyArchiveBlobStream\(\{\s*record:\s*dockerManifest\[0\]/u,
    'manifest.json must be parsed and supplied before streaming');
    assert.doesNotMatch(proof, /verifyArchiveBlobStream\(layer, diffIds\[index\]\)/u,
      'readers must not assume the remote descriptor digest is the local Docker archive path');
    assert.match(proof, /createGunzip\(\)/u,
      'compressed OCI layers must be streamed through gzip before DiffID comparison');
  }
  assert.match(cronProof,
    /encoding:\s*Object\.hasOwn\(options, 'encoding'\)\s*\?\s*options\.encoding\s*:\s*'utf8'/u,
  'pg_cron archive reads must preserve an explicit null encoding as exact Buffer bytes');
});

test('portable OCI layers remain bound to exact config diff IDs', () => {
  const descriptor = {
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    digest: `sha256:${'1'.repeat(64)}`,
    size: 123,
  };
  const proof = {
    descriptor,
    compressedBytes: 123,
    compressedSha256: descriptor.digest,
    expectedDiffId: `sha256:${'2'.repeat(64)}`,
    uncompressedSha256: `sha256:${'2'.repeat(64)}`,
  };
  assert.equal(verifyB2ReviewedOciLayerIdentity(proof), true);
  assert.throws(() => verifyB2ReviewedOciLayerIdentity({
    ...proof,
    uncompressedSha256: `sha256:${'3'.repeat(64)}`,
  }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');
  assert.throws(() => verifyB2ReviewedOciLayerIdentity({
    ...proof,
    compressedSha256: proof.expectedDiffId,
  }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');

  const tarDiffId = `sha256:${'4'.repeat(64)}`;
  const tarProof = {
    descriptor: {
      mediaType: 'application/vnd.oci.image.layer.v1.tar',
      digest: tarDiffId,
      size: 456,
    },
    compressedBytes: 456,
    compressedSha256: tarDiffId,
    expectedDiffId: tarDiffId,
    uncompressedSha256: tarDiffId,
  };
  assert.equal(verifyB2ReviewedOciLayerIdentity(tarProof), true);
  for (const mutation of [
    { expectedDiffId: `sha256:${'5'.repeat(64)}` },
    { compressedBytes: 455 },
    { compressedSha256: `sha256:${'6'.repeat(64)}` },
    { descriptor: { ...tarProof.descriptor, mediaType: 'application/octet-stream' } },
  ]) assert.throws(() => verifyB2ReviewedOciLayerIdentity({ ...tarProof, ...mutation }),
    error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');
});

test('Docker 28 LayerSources remain exactly bound to OCI descriptors and config DiffIDs', () => {
  const diffIds = [
    `sha256:${'7'.repeat(64)}`,
    `sha256:${'8'.repeat(64)}`,
  ];
  const platformLayers = [
    {
      mediaType: 'application/vnd.oci.image.layer.v1.tar',
      digest: diffIds[0],
      size: 512,
    },
    {
      mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
      digest: `sha256:${'9'.repeat(64)}`,
      size: 256,
    },
  ];
  const record = {
    Config: `blobs/sha256/${reviewedImageId.slice(7)}`,
    RepoTags: null,
    Layers: diffIds.map(digest => `blobs/sha256/${digest.slice(7)}`),
    LayerSources: Object.fromEntries(diffIds.map((digest, index) => [digest, platformLayers[index]])),
  };
  const proof = { record, diffIds, platformLayers };
  assert.equal(verifyB2ReviewedOciDockerManifestRecord(proof), true);

  const withoutLayerSources = {
    ...record,
    Layers: platformLayers.map(layer => `blobs/sha256/${layer.digest.slice(7)}`),
  };
  delete withoutLayerSources.LayerSources;
  assert.equal(verifyB2ReviewedOciDockerManifestRecord({
    ...proof,
    record: withoutLayerSources,
  }), true, 'containerd archives without compatibility LayerSources remain supported');

  for (const mutation of [
    value => { value.LayerSources[diffIds[0]].digest = `sha256:${'a'.repeat(64)}`; },
    value => { value.LayerSources[diffIds[0]].size += 1; },
    value => { value.LayerSources[diffIds[0]].unexpected = true; },
    value => { value.LayerSources[`sha256:${'b'.repeat(64)}`] = platformLayers[0]; },
    value => { delete value.LayerSources[diffIds[0]]; },
    value => { value.Layers.reverse(); },
    value => { value.Unexpected = true; },
  ]) {
    const changed = structuredClone(record);
    mutation(changed);
    assert.throws(() => verifyB2ReviewedOciDockerManifestRecord({ ...proof, record: changed }),
      error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');
  }
});

test('Docker 28 classic archives stream DiffID paths while descriptor archives retain gzip identity', () => {
  const classicBytes = Buffer.from('classic-moby-uncompressed-layer-tar', 'utf8');
  const classicDiffId = hash(classicBytes);
  const remoteDescriptor = {
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    digest: `sha256:${'c'.repeat(64)}`,
    size: 17,
  };
  const classicPath = `blobs/sha256/${classicDiffId.slice(7)}`;
  const compressedPath = `blobs/sha256/${remoteDescriptor.digest.slice(7)}`;
  const classicRecord = {
    Config: `blobs/sha256/${reviewedImageId.slice(7)}`,
    RepoTags: null,
    Layers: [classicPath],
    LayerSources: { [classicDiffId]: remoteDescriptor },
  };
  const classicInput = {
    record: classicRecord,
    diffIds: [classicDiffId],
    platformLayers: [remoteDescriptor],
    index: 0,
    archiveEntries: [classicPath],
  };
  const classicSelection = resolveB2ReviewedOciArchiveLayer(classicInput);
  assert.deepEqual(classicSelection, {
    path: classicPath,
    storage: 'diff-id-tar',
    descriptor: remoteDescriptor,
    expectedDiffId: classicDiffId,
  });
  assert.notEqual(classicSelection.path, compressedPath);
  assert.equal(classicInput.archiveEntries.includes(compressedPath), false,
    'a classic Moby archive need not contain the remote compressed blob');
  assert.equal(verifyB2ReviewedOciArchiveLayerBytes({
    ...classicInput,
    archiveBytes: classicBytes.length,
    archiveSha256: classicDiffId,
    uncompressedSha256: classicDiffId,
  }), true);

  const compressedBytes = Buffer.from('descriptor-gzip-bytes', 'utf8');
  const uncompressedBytes = Buffer.from('descriptor-uncompressed-tar', 'utf8');
  const descriptor = {
    mediaType: 'application/vnd.oci.image.layer.v1.tar+gzip',
    digest: hash(compressedBytes),
    size: compressedBytes.length,
  };
  const diffId = hash(uncompressedBytes);
  const descriptorPath = `blobs/sha256/${descriptor.digest.slice(7)}`;
  const descriptorInput = {
    record: {
      Config: `blobs/sha256/${reviewedImageId.slice(7)}`,
      RepoTags: null,
      Layers: [descriptorPath],
    },
    diffIds: [diffId],
    platformLayers: [descriptor],
    index: 0,
    archiveEntries: [descriptorPath],
  };
  assert.deepEqual(resolveB2ReviewedOciArchiveLayer(descriptorInput), {
    path: descriptorPath,
    storage: 'descriptor-blob',
    descriptor,
    expectedDiffId: diffId,
  });
  assert.equal(verifyB2ReviewedOciArchiveLayerBytes({
    ...descriptorInput,
    archiveBytes: compressedBytes.length,
    archiveSha256: descriptor.digest,
    uncompressedSha256: diffId,
  }), true);

  for (const invalid of [
    { ...classicInput, archiveEntries: [compressedPath] },
    { ...classicInput, record: { ...classicRecord, Layers: [compressedPath] }, archiveEntries: [compressedPath] },
    { ...classicInput, record: { ...classicRecord, LayerSources: { [classicDiffId]: { ...remoteDescriptor, size: 18 } } } },
  ]) assert.throws(() => resolveB2ReviewedOciArchiveLayer(invalid),
    error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');

  assert.throws(() => verifyB2ReviewedOciArchiveLayerBytes({
    ...classicInput,
    archiveBytes: classicBytes.length,
    archiveSha256: remoteDescriptor.digest,
    uncompressedSha256: classicDiffId,
  }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID',
  'classic archive bytes must hash to the DiffID rather than the remote compressed digest');
});

test('PG17 catalog evidence is branded as a component and excludes every synthetic cron row', () => {
  assert.match(catalogProof, /const catalogVersion = process\.argv\.includes\('--catalog-v2'\) \? 2 : 1;/u);
  assert.match(catalogProof, /schemaVersion:\s*catalogVersion,\s*kind:\s*`nelyon-b2-postgres-catalog-evidence-v\$\{catalogVersion\}`/u);
  assert.match(preparation, /!\[1, 2\]\.includes\(input\.schemaVersion\) \|\| input\.kind !== `nelyon-b2-postgres-catalog-evidence-v\$\{input\.schemaVersion\}`/u,
    'the consumer must accept only matching explicit V1/V2 envelope kinds');
  for (const [selected, v2, v1] of [
    ['B2_CATALOG_SQL', 'B2_CATALOG_SQL_V2', 'catalogSqlV1'],
    ['B2_DATABASE_FUNCTION_SCOPE', 'B2_DATABASE_FUNCTION_SCOPE_V2', 'functionsV1'],
    ['B2_DATABASE_RELATION_SCOPE', 'B2_DATABASE_RELATION_SCOPE_V2', 'relationsV1'],
    ['B2_RELATION_ACL_SQL', 'B2_RELATION_ACL_SQL_V2', 'relationAclSqlV1'],
  ]) assert.ok(catalogProof.includes(`const ${selected} = catalogVersion === 2 ? ${v2} : ${v1};`),
    `${selected} must select the exact V1 or V2 reviewed profile`);
  assert.match(catalogProof, /catalogVersion === 2 \? reviewedB2DatabaseFunctionRequestsV2\(\) : reviewedB2DatabaseFunctionRequests\(\)/u);
  assert.match(catalogProof, /mintEligibility:\s*'CATALOG_COMPONENT_ONLY'/);
  assert.match(catalogProof, /syntheticCronAuthorityExcluded:\s*true/);
  assert.match(catalogProof, /pgCronExtension:\s*false/);
  assert.match(catalogProof, /catalogRows:\s*catalogRows\.filter\(row\s*=>\s*row\.kind\s*!==\s*'cron_job'\)/);
  assert.match(catalogProof, /functionSecurityRows,\s*relationAclRows:/,
    'authority evidence must expose the normalized security projection');
  assert.match(catalogProof, /identity:\s*`\$\{row\.schema\}\.\$\{row\.name\}\(\$\{row\.argument_types\.join\(','\)\.replaceAll\(' ',\s*''\)\}\)`/,
    'function security identities must be derived from the exact PostgreSQL argument-type identity');
  for (const field of ['owner', 'securityDefiner', 'searchPath', 'definitionSha256', 'acl', 'execute']) {
    assert.match(catalogProof, new RegExp(`${field}:\\s*`), `normalized function security must retain ${field}`);
  }
  assert.match(catalogProof, /definitionSha256:\s*sha256\(row\.definition\)/,
    'raw definitions must be replaced by a deterministic digest');
  assert.doesNotMatch(catalogProof, /functionSecurityRows:\s*functionRows/,
    'raw function definitions and unrelated fields must not enter the capability');
  assert.match(catalogProof, /capabilitySha256:\s*sha256\(canonicalJson\(core\)\)/);
  assert.match(catalogProof, /20260916045152_canonical_media_ready_identity_immutability_v1\.sql/,
    'the proof setup must load the migration that owns the production trigger bytes');
  assert.match(catalogProof, /extractTrigger\(canonicalMediaIdentity,\s*'media_assets_guard_ready_identity'\)/,
    'the proof setup must install the exact production trigger definition');
  assert.match(catalogProof, /public\.media_assets\.media_assets_guard_ready_identity/,
    'the emitted catalog must require the production trigger identity');
  assert.doesNotMatch(catalogProof, /create\s+trigger\s+proof_identity\b/i,
    'a proof-only trigger identity must never enter authority evidence');
  assert.doesNotMatch(catalogProof, /mintEligibility:\s*'PRODUCTION_(?:AUTHORITY|CRON)_READY'/);
});

test('PG17 catalog predecessor replays the exact hosted ACLs retained by B2', () => {
  assert.match(catalogProof, /const productionEquivalentPredecessorAcl\s*=\s*`/u,
    'the authority catalog must make its hosted predecessor ACL bootstrap explicit');
  for (const statement of [
    'revoke all on function public.create_carousel_post(text,text,uuid[]) from public, anon;',
    'grant execute on function public.create_carousel_post(text,text,uuid[]) to authenticated, service_role;',
    'revoke all on function public.create_photo_post_with_media(text,text,uuid) from public, anon;',
    'grant execute on function public.create_photo_post_with_media(text,text,uuid) to authenticated, service_role;',
    'grant all privileges on table public.media_assets, public.media_asset_links to service_role;',
  ]) assert.ok(catalogProof.includes(statement), `missing production predecessor DCL: ${statement}`);
  assert.match(catalogProof, /sql\(productionEquivalentPredecessorAcl\)/u,
    'the production-equivalent DCL must execute before successor evidence is captured');
  assert.match(catalogProof, /const b2Migration = readB2DisposableProofMigration\(catalogVersion\);/u);
  assert.equal(B2_V1_MIGRATION_SHA256, '16b1ae5286b8e9fe6e067c49df34769ea2b30df57828fd2309d1fadcbdca7639');
  assert.equal(hash(readB2DisposableProofMigration(1)), `sha256:${B2_V1_MIGRATION_SHA256}`,
    'historical V1 must retain the reviewed migration bytes');
  assert.equal(readB2DisposableProofMigration(2), readFileSync(new URL(
    '../supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql', import.meta.url), 'utf8').replace(/\r\n/gu, '\n'),
  'V2 must apply the current reviewed migration bytes');
  for (const version of [0, 3, '1', null]) assert.throws(() => readB2DisposableProofMigration(version),
    error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');
  const predecessorApplies = [...catalogProof.matchAll(/\bsql\(productionEquivalentPredecessorAcl\)/gu)];
  const migrationApplies = [...catalogProof.matchAll(/\bsql\(b2Migration\)/gu)];
  const proofCall = catalogProof.lastIndexOf('runB2PostgresQueryProof();');
  assert.equal(predecessorApplies.length, 1);
  assert.equal(migrationApplies.length, 2, 'both recovery and ordinary proof branches must apply the selected migration');
  assert.ok(proofCall >= 0, 'the successor catalog proof must execute');
  for (const apply of migrationApplies) assert.ok(predecessorApplies[0].index < apply.index && apply.index < proofCall,
    'each B2 migration apply must follow hosted predecessor ACL setup and precede successor catalog proof');
  assert.match(catalogProof, /inherited create RPC ACL exactly matches production predecessor/u,
    'the real PostgreSQL proof must assert the inherited RPC ACL and effective execution matrix');
  assert.match(catalogProof, /public media relation ACL exactly matches production predecessor/u,
    'the real PostgreSQL proof must assert the hosted service_role table ACL and access matrix');
});

test('real pg_cron evidence binds the exact extension, hosted role, image and database normalization', () => {
  assert.match(cronProof, /kind:\s*'nelyon-b2-real-pg-cron-evidence-v1'/);
  assert.match(cronProof, /mintEligibility:\s*'PRODUCTION_CRON_COMPONENT'/);
  assert.match(cronProof, /pgCronVersion:\s*'1\.6\.4'/);
  assert.match(cronProof, /roleSuperuser:\s*false/);
  assert.match(cronProof, /roleBypassRls:\s*true/);
  assert.match(cronProof, /imageId,\s*pgCron:/);
  assert.match(cronProof, /contract:\s*'supabase-hosted-primary-database-v1'/);
  assert.match(cronProof, /observed:\s*'postgres'/);
  assert.match(cronProof, /normalized:\s*'postgres'/);
  assert.match(cronProof, /identity:\s*'process-scheduled-publications-b2'/);
  assert.match(cronProof, /commandSha256:\s*sha256\('select public\.wake_scheduled_publications_b2_v1\(\)'\)/);
  assert.match(cronProof, /capabilitySha256:\s*sha256\(canonicalJson\(core\)\)/);
  assert.match(cronProof, /expectedImageIndexDigest\s*=\s*'sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453'/);
  assert.match(cronProof, /expectedAmd64ManifestDigest\s*=\s*'sha256:b021e96054128399f84f24e39d29c21ee7c7169515e5d9e4e99ff15d5043d1d8'/);
  assert.match(cronProof, /expectedImageId\s*=\s*'sha256:2d3ac69ad5c95d81458cc93a6cc6c31a98dfa00cd28f88a0a9358d315e1c357a'/);
  assert.match(cronProof, /image\s*=\s*`public\.ecr\.aws\/supabase\/postgres@\$\{expectedImageIndexDigest\}`/);
  assert.match(cronProof, /verifyB2ReviewedPostgresImageIdentity\(/u,
    'the proof must validate the reviewed OCI index, platform manifest, and config as distinct identities');
  assert.match(cronProof, /'image',\s*'save',\s*'-o'/u,
    'the config identity must come from a portable exact local archive, not Docker image inspect .Id');
  assert.doesNotMatch(cronProof, /'image',\s*'save',\s*'--platform'/u);
  assert.doesNotMatch(cronProof, /'image',\s*'inspect',\s*'--platform'/u);
  assert.match(cronProof,
    /layoutDescriptor\.digest\s*===\s*expectedImageIndexDigest\s*\?\s*'oci'\s*:\s*'oci-platform'/u);
  assert.match(cronProof, /unsafe or duplicate reviewed image archive entry/u);
  assert.doesNotMatch(cronProof, /imageId\s*=\s*imageMetadata\.Id/u,
    'Docker 29 may expose the index or platform manifest through .Id, so .Id is not a config identity');
  assert.match(cronProof,
    /pullPolicy\s*=\s*process\.env\.NELYON_B2_REVIEWED_PROOF\s*===\s*'1'\s*\?\s*'always'\s*:\s*'never'/u,
    'a clean reviewed runner fetches the immutable index while direct local proof cannot fall back to a tag');
  assert.match(cronProof, /`--pull=\$\{pullPolicy\}`/u);
  assert.match(cronProof, /'--platform',\s*'linux\/amd64'/u);
  assert.match(cronProof, /RepoDigests:\s*\[expectedImageId\]/u,
    'the real proof must reject substituting the config identity for the OCI index RepoDigest');
  assert.match(cronProof, /run\(dockerBin,\s*args/u,
    'the proof must execute the exact validated Docker binary, never a PATH lookup');
  assert.doesNotMatch(cronProof, /run\(['"]docker['"]/u);
  assert.doesNotMatch(cronProof, /supabase\/postgres:(?!@)/u,
    'no mutable Supabase PostgreSQL tag may enter the proof boundary');
});

test('catalog proof authority mode is portable and bound to the same reviewed image digest', () => {
  assert.doesNotMatch(catalogProof, /D:\/CodexTemp|postgres-17\.11-disposable/u);
  assert.match(catalogProof, /process\.platform\s*===\s*'win32'\s*\?\s*`\$\{tool\}\.exe`\s*:\s*tool/u,
    'local fallback selects the executable suffix by platform instead of hardcoding Windows');
  assert.match(catalogProof, /expectedImageIndexDigest\s*=\s*'sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453'/);
  assert.match(catalogProof, /expectedAmd64ManifestDigest\s*=\s*'sha256:b021e96054128399f84f24e39d29c21ee7c7169515e5d9e4e99ff15d5043d1d8'/);
  assert.match(catalogProof, /expectedImageId\s*=\s*'sha256:2d3ac69ad5c95d81458cc93a6cc6c31a98dfa00cd28f88a0a9358d315e1c357a'/);
  assert.match(catalogProof, /image\s*=\s*`public\.ecr\.aws\/supabase\/postgres@\$\{expectedImageIndexDigest\}`/);
  assert.match(catalogProof, /verifyB2ReviewedPostgresImageIdentity\(/u,
    'catalog evidence must validate the reviewed OCI index, platform manifest, and config independently');
  assert.match(catalogProof, /'image',\s*'save',\s*'-o'/u,
    'catalog config identity must come from the portable exact local archive');
  assert.doesNotMatch(catalogProof, /'image',\s*'save',\s*'--platform'/u);
  assert.doesNotMatch(catalogProof, /'image',\s*'inspect',\s*'--platform'/u);
  assert.match(catalogProof,
    /layoutDescriptor\.digest\s*===\s*expectedImageIndexDigest\s*\?\s*'oci'\s*:\s*'oci-platform'/u);
  assert.match(catalogProof, /unsafe or duplicate reviewed image archive entry/u);
  assert.doesNotMatch(catalogProof, /imageId\s*=\s*imageMetadata\.Id/u,
    'catalog evidence cannot treat Docker image inspect .Id as the config digest');
  assert.match(catalogProof, /dockerMode\s*=\s*process\.argv\.includes\('--authority-evidence'\)/u);
  assert.match(catalogProof,
    /pullPolicy\s*=\s*process\.env\.NELYON_B2_REVIEWED_PROOF\s*===\s*'1'\s*\?\s*'always'\s*:\s*'never'/u,
    'reviewed catalog proof fetches the immutable index while direct local proof remains cache-only');
  assert.match(catalogProof, /`--pull=\$\{pullPolicy\}`/u);
  assert.match(catalogProof, /'--platform',\s*'linux\/amd64'/u);
  assert.match(catalogProof, /RepoDigests:\s*\[expectedImageId\]/u,
    'catalog proof must reject substituting the config identity for the OCI index RepoDigest');
  assert.doesNotMatch(catalogProof, /(?:host|spawn)\(['"]docker['"]/u,
    'catalog proof must not execute a Docker shim found through PATH');
  assert.doesNotMatch(catalogProof, /supabase\/postgres:(?!@)/u,
    'catalog proof cannot fall back to a mutable image tag');
  assert.match(catalogProof, /rmSync\(cluster,\{recursive:true,force:true,maxRetries:10,retryDelay:100\}\)/u,
    'cleanup must remain idempotent when an empty disposable cluster directory was already removed');
  assert.match(catalogProof, /rmSync\(scratch,\{recursive:true,force:true,maxRetries:10,retryDelay:100\}\)/u,
    'cleanup must remain idempotent while retaining the exact verified scratch boundary');
});

test('reviewed proof child environment rejects preload and package-manager hooks', () => {
  const sanitized = sanitizeB2ReviewedProofEnvironment({
    PATH: '/trusted/bin', HOME: '/trusted/home', TMPDIR: '/tmp', LANG: 'C.UTF-8',
    NELYON_B2_DOCKER_BIN: trustedDockerBin,
    NODE_OPTIONS: '--import=/tmp/hostile.mjs', npm_config_node_options: '--require=/tmp/hostile.cjs',
    NODE_PATH: '/tmp/hostile-node-path', ENV: '/tmp/hostile-env',
    NPM_CONFIG_USERCONFIG: '/tmp/hostile-npmrc', npm_execpath: '/tmp/hostile-npm',
    npm_node_execpath: '/tmp/hostile-node', npm_package_json: '/tmp/hostile-package',
    INIT_CWD: '/tmp/hostile', BASH_ENV: '/tmp/hostile', GITHUB_PATH: '/tmp/hostile-github-path',
    DOCKER_CONTEXT: 'hostile', DOCKER_HOST: 'tcp://hostile.invalid:2375',
    HTTP_PROXY: 'http://hostile.invalid', HTTPS_PROXY: 'http://hostile.invalid',
    ALL_PROXY: 'socks://hostile.invalid', NO_PROXY: '*', FTP_PROXY: 'http://hostile.invalid',
    RSYNC_PROXY: 'hostile.invalid:873', http_proxy: 'http://hostile.invalid',
    SUPABASE_ACCESS_TOKEN: 'secret', CLOUDFLARE_API_TOKEN: 'secret',
  });
  assert.deepEqual({ ...sanitized }, {
    HOME: '/trusted/home', LANG: 'C.UTF-8', PATH: '/trusted/bin', TMPDIR: '/tmp',
    CI: 'true', NO_COLOR: '1', NELYON_B2_DOCKER_BIN: trustedDockerBin, NELYON_B2_REVIEWED_PROOF: '1',
  });
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'ENV', 'npm_config_node_options', 'NPM_CONFIG_USERCONFIG',
    'npm_execpath', 'npm_node_execpath', 'npm_package_json', 'INIT_CWD', 'BASH_ENV', 'GITHUB_PATH',
    'DOCKER_CONTEXT', 'DOCKER_HOST', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'FTP_PROXY',
    'RSYNC_PROXY', 'http_proxy',
    'SUPABASE_ACCESS_TOKEN', 'CLOUDFLARE_API_TOKEN']) assert.equal(Object.hasOwn(sanitized, key), false);
  assert.throws(() => sanitizeB2ReviewedProofEnvironment({
    PATH: '/tmp/hostile-shim', NELYON_B2_DOCKER_BIN: process.platform === 'win32'
      ? 'C:\\tmp\\docker.exe' : '/tmp/docker',
  }), 'a caller-selected Docker executable must fail closed');
  assert.throws(() => sanitizeB2ReviewedProofEnvironment(new Proxy({}, { ownKeys() { throw new Error('hostile'); } })));
  assert.throws(() => sanitizeB2ReviewedProofEnvironment(Object.defineProperty({}, 'PATH', {
    enumerable: true, get() { throw new Error('hostile accessor'); },
  })));
  assert.doesNotMatch(preparation, /env:\s*\{\s*\.\.\.process\.env/u);
});

test('neither component alone claims complete private-authority mint eligibility', () => {
  for (const proof of [catalogProof, cronProof]) {
    assert.doesNotMatch(proof, /mintEligibility:\s*'(?:AUTHORITY_READY|PRODUCTION_AUTHORITY|MINT_READY)'/);
  }
});

test('only the fixed reviewed child-process boundary can mint opaque evidence capabilities', () => {
  assert.doesNotMatch(preparation, /export function attestB2(?:PostgresCatalog|RealPgCron)Evidence/u);
  assert.match(preparation, /export function runB2ReviewedAuthorityEvidenceProofs\(options = \{\}\)/u);
  assert.match(preparation, /own\(options, Object\.hasOwn\(options, 'catalogVersion'\) \? \['catalogVersion'\] : \[\]\);\s*const catalogVersion = options\.catalogVersion \?\? 1;\s*catalogScope\(catalogVersion\);/u,
    'the capability boundary must retain default V1 and allow only the reviewed version option');
  assert.match(preparation, /if \(schemaVersion === 1\) return \{[^}]*rawCount: 66,[^}]*recordCount: B2_AUTHORITY_CATALOG_RECORD_COUNT_V1 \};\s*if \(schemaVersion === 2\) return \{[^}]*rawCount: 73,[^}]*recordCount: B2_AUTHORITY_CATALOG_RECORD_COUNT_V2 \};\s*fail\(\);/u,
    'only exact V1 and V2 catalog scopes may reach the proof subprocess');
  for (const [version, count] of [[1, 113], [2, 123]]) assert.ok(preparation.includes(
    `export const B2_AUTHORITY_CATALOG_RECORD_COUNT_V${version} = ${count};`));
  assert.match(preparation, /execFileSync\(process\.execPath, \[runner, '--authority-evidence',\s*\.\.\.\(catalogVersion === 2 \? \['--catalog-v2'\] : \[\]\)\]/u);
  assert.match(preparation, /postgresCatalogEvidenceEnvelope\(runReviewedProof\(REVIEWED_PROOF_RUNNERS\.catalog, catalogVersion\)\);\s*if \(catalogValue\.schemaVersion !== catalogVersion\) fail\(\);/u);
  assert.match(preparation, /realPgCronEvidenceEnvelope\(runReviewedProof\(REVIEWED_PROOF_RUNNERS\.cron, catalogVersion\)\)/u);
  for (const options of [{ catalogVersion: 0 }, { catalogVersion: 3 }, { catalogVersion: '2' },
    { catalogVersion: 2, runner: 'unreviewed' }]) assert.throws(() => runB2ReviewedAuthorityEvidenceProofs(options),
    error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID');
  assert.match(preparation, /NELYON_B2_DOCKER_BIN/u);
  assert.match(preparation, /path: 'scripts\/prove-web-control-centers-b2-disposable\.mjs'/u);
  assert.match(preparation, /path: 'scripts\/prove-web-control-centers-b2-pg-cron-disposable\.mjs'/u);
  assert.match(preparation, /postgresCatalogEvidenceValues\.set\(catalogEvidence, catalogValue\)/u);
  assert.match(preparation, /pgCronEvidenceValues\.set\(pgCronEvidence, cronValue\)/u);
});
