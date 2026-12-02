import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createGunzip } from 'node:zlib';
import {
  resolveB2ReviewedOciArchiveLayer,
  verifyB2ReviewedOciArchiveLayerBytes,
  verifyB2ReviewedPostgresImageIdentity,
} from './nelyon-b2-authority-preparation.mjs';

const repository = resolve(import.meta.dirname, '..');
const expectedImageIndexDigest = 'sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453';
const expectedAmd64ManifestDigest = 'sha256:b021e96054128399f84f24e39d29c21ee7c7169515e5d9e4e99ff15d5043d1d8';
const expectedImageId = 'sha256:2d3ac69ad5c95d81458cc93a6cc6c31a98dfa00cd28f88a0a9358d315e1c357a';
const image = `public.ecr.aws/supabase/postgres@${expectedImageIndexDigest}`;
const pullPolicy = process.env.NELYON_B2_REVIEWED_PROOF === '1' ? 'always' : 'never';
const expectedDockerBin = process.platform === 'linux' ? '/usr/bin/docker'
  : process.platform === 'win32' ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe' : null;
const dockerBin = process.env.NELYON_B2_DOCKER_BIN ?? expectedDockerBin;
const expectedTarBin = process.platform === 'linux' ? '/usr/bin/tar'
  : process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : null;
const tarBin = expectedTarBin;
const dockerPath = process.platform === 'win32' ? win32 : posix;
assert.ok(expectedDockerBin, `unsupported Docker proof platform: ${process.platform}`);
assert.equal(dockerBin, expectedDockerBin, 'Docker proof executable must be the fixed platform path');
assert.equal(dockerPath.isAbsolute(dockerBin), true, 'Docker proof executable must be absolute');
assert.equal(dockerPath.normalize(dockerBin), dockerBin, 'Docker proof executable must be normalized');
assert.equal(dockerPath.basename(dockerBin), process.platform === 'win32' ? 'docker.exe' : 'docker');
const dockerStat = lstatSync(dockerBin);
assert.equal(dockerStat.isFile(), true, 'Docker proof executable must be a regular file');
assert.equal(dockerStat.isSymbolicLink(), false, 'Docker proof executable must not be a symlink');
assert.equal(realpathSync(dockerBin), dockerBin, 'Docker proof executable realpath must be exact');
if (process.platform === 'linux') {
  assert.equal(dockerStat.uid, 0, 'Docker proof executable must be root-owned');
  assert.equal(dockerStat.mode & 0o022, 0, 'Docker proof executable must not be group/world-writable');
}
assert.ok(expectedTarBin, 'reviewed image archive platform must provide the fixed tar executable');
assert.equal(dockerPath.isAbsolute(tarBin), true, 'tar executable must be absolute');
assert.equal(dockerPath.normalize(tarBin), tarBin, 'tar executable must be normalized');
const tarStat = lstatSync(tarBin);
assert.equal(tarStat.isFile(), true, 'tar executable must be a regular file');
assert.equal(tarStat.isSymbolicLink(), false, 'tar executable must not be a symlink');
assert.equal(realpathSync(tarBin), tarBin, 'tar executable realpath must be exact');
if (process.platform === 'linux') {
  assert.equal(tarStat.uid, 0, 'tar executable must be root-owned');
  assert.equal(tarStat.mode & 0o022, 0, 'tar executable must not be group/world-writable');
}
const container = `nelyon-b2-r5-c1-pgcron-${process.pid}-${randomUUID().slice(0, 8)}`;
const migration = readFileSync(resolve(repository, 'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql'), 'utf8');
const activation = migration.match(/do \$activation\$[\s\S]*?\$activation\$;/i)?.[0];
assert.ok(activation, 'B2 cron activation block must remain extractable');
let scratch = null;
let imageArchive = null;

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    cwd: repository,
    encoding: Object.hasOwn(options, 'encoding') ? options.encoding : 'utf8',
    windowsHide: true,
    timeout: options.timeout ?? 45_000,
    input: options.input,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (!options.allowFailure) {
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
  return result;
};

const docker = (args, options) => run(dockerBin, args, options);
const reviewedImageArchiveInput = async imageMetadata => {
  assert.equal(typeof imageArchive, 'string', 'reviewed image archive must be initialized');
  const listed = run(tarBin, ['-tf', imageArchive], { timeout: 30_000 }).stdout
    .split(/\r?\n/u).filter(Boolean);
  const entries = new Set();
  for (const name of listed) {
    const path = name.endsWith('/') ? name.slice(0, -1) : name;
    const segments = path.split('/');
    assert.ok(path && !path.includes('\\') && !path.includes('\0') && !path.includes('\r')
      && !path.startsWith('/') && !/^[A-Za-z]:/u.test(path)
      && segments.every(segment => segment && segment !== '.' && segment !== '..')
      && !entries.has(path), `unsafe or duplicate reviewed image archive entry: ${JSON.stringify(name)}`);
    entries.add(path);
  }
  const readEntryBytes = path => {
    assert.equal(entries.has(path), true, `reviewed image archive entry missing: ${path}`);
    const bytes = run(tarBin, ['-xOf', imageArchive, path], { timeout: 30_000, encoding: null }).stdout;
    assert.equal(Buffer.isBuffer(bytes), true, `reviewed image archive entry must be exact bytes: ${path}`);
    return bytes;
  };
  const readEntry = path => {
    const bytes = readEntryBytes(path);
    const value = bytes.toString('utf8');
    assert.deepEqual(Buffer.from(value, 'utf8'), bytes, `reviewed image archive entry must be UTF-8: ${path}`);
    return value;
  };
  const archiveBlobPath = descriptor => {
    assert.equal(typeof descriptor?.digest, 'string', 'reviewed OCI descriptor digest must be a string');
    assert.match(descriptor.digest, /^sha256:[0-9a-f]{64}$/u, 'reviewed OCI descriptor digest must be sha256');
    assert.equal(Number.isSafeInteger(descriptor.size) && descriptor.size > 0, true,
      'reviewed OCI descriptor size must be a positive safe integer');
    return `blobs/sha256/${descriptor.digest.slice(7)}`;
  };
  const verifyArchiveBlob = descriptor => {
    const path = archiveBlobPath(descriptor);
    const bytes = readEntryBytes(path);
    assert.equal(bytes.length, descriptor.size, `reviewed OCI archive blob size mismatch: ${path}`);
    assert.equal(`sha256:${sha256(bytes)}`, descriptor.digest,
      `reviewed OCI archive blob digest mismatch: ${path}`);
    return { path, bytes };
  };
  const verifyArchiveBlobStream = layerInput => {
    const selection = resolveB2ReviewedOciArchiveLayer(layerInput);
    const { descriptor, path, storage } = selection;
    return new Promise((accept, reject) => {
      const archiveDigest = createHash('sha256');
      const uncompressedDigest = createHash('sha256');
      const gzip = storage === 'descriptor-blob'
        && descriptor.mediaType === 'application/vnd.oci.image.layer.v1.tar+gzip';
      const gunzip = gzip ? createGunzip() : null;
      let length = 0;
      let streamEnded = false;
      let closeCode = null;
      let settled = false;
      let timer;
      const child = spawn(tarBin, ['-xOf', imageArchive, path], {
        cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else accept();
      };
      const verify = () => {
        if (settled || closeCode === null || !streamEnded) return;
        try {
          assert.equal(closeCode, 0, `reviewed OCI archive blob extraction failed: ${path}`);
          verifyB2ReviewedOciArchiveLayerBytes({
            ...layerInput,
            archiveBytes: length,
            archiveSha256: `sha256:${archiveDigest.digest('hex')}`,
            uncompressedSha256: `sha256:${uncompressedDigest.digest('hex')}`,
          });
          finish();
        } catch (error) { finish(error); }
      };
      timer = setTimeout(() => {
        child.kill();
        finish(new Error('reviewed OCI archive blob verification timed out'));
      }, 120_000);
      child.stdout.on('data', bytes => {
        length += bytes.length;
        archiveDigest.update(bytes);
        if (gzip) {
          if (!gunzip.write(bytes)) child.stdout.pause();
        } else uncompressedDigest.update(bytes);
        if (storage === 'descriptor-blob' && length > descriptor.size) child.kill();
      });
      if (gzip) {
        gunzip.on('data', bytes => uncompressedDigest.update(bytes));
        gunzip.on('drain', () => child.stdout.resume());
        gunzip.once('error', error => { child.kill(); finish(error); });
        gunzip.once('end', () => { streamEnded = true; verify(); });
        child.stdout.once('end', () => gunzip.end());
      } else child.stdout.once('end', () => { streamEnded = true; verify(); });
      child.stderr.resume();
      child.once('error', finish);
      child.once('close', code => {
        closeCode = code;
        if (code !== 0) finish(new Error(`reviewed OCI archive blob extraction failed: ${path}`));
        else verify();
      });
    });
  };
  const hasIndex = entries.has('index.json');
  const hasOciLayout = entries.has('oci-layout');
  const hasOciBlobs = [...entries].some(name => name === 'blobs' || name.startsWith('blobs/'));
  assert.equal(hasIndex, hasOciLayout, 'mixed OCI and Docker legacy archive markers are forbidden');
  assert.equal(hasOciLayout, hasOciBlobs, 'mixed OCI and Docker legacy archive markers are forbidden');
  const configHex = expectedImageId.slice(7);
  if (!hasOciLayout) {
    assert.equal(entries.has(`${configHex}.json`), true, 'reviewed Docker legacy config entry missing');
    const dockerManifestJson = readEntry('manifest.json');
    const dockerManifest = JSON.parse(dockerManifestJson);
    assert.equal(Array.isArray(dockerManifest) && dockerManifest.length === 1, true,
      'reviewed Docker legacy manifest must contain exactly one image');
    for (const path of dockerManifest[0]?.Layers ?? []) {
      assert.equal(entries.has(path), true, `reviewed Docker legacy layer missing: ${path}`);
    }
    return {
      archiveFormat: 'docker-legacy', imageMetadata,
      layoutIndexJson: null, imageIndexJson: null, dockerManifestJson,
      platformManifestJson: null, configJson: readEntry(`${configHex}.json`),
    };
  }

  const ociLayout = JSON.parse(readEntry('oci-layout'));
  assert.equal(ociLayout?.imageLayoutVersion !== '1.0.0', false, 'reviewed OCI layout version must be 1.0.0');
  assert.deepEqual(Object.keys(ociLayout), ['imageLayoutVersion'], 'reviewed OCI layout schema must be exact');
  const layoutIndexJson = readEntry('index.json');
  const layoutIndex = JSON.parse(layoutIndexJson);
  assert.equal(layoutIndex?.schemaVersion, 2, 'reviewed OCI layout index schema must be 2');
  assert.equal(Array.isArray(layoutIndex.manifests) && layoutIndex.manifests.length === 1, true,
    'reviewed OCI layout must contain exactly one root descriptor');
  const layoutDescriptor = layoutIndex.manifests[0];
  const layoutManifest = verifyArchiveBlob(layoutDescriptor);
  const layoutManifestPath = `blobs/sha256/${layoutDescriptor.digest.slice(7)}`;
  assert.equal(layoutManifest.path, layoutManifestPath, 'reviewed OCI root descriptor path must be exact');
  const archiveFormat = layoutDescriptor.digest === expectedImageIndexDigest ? 'oci' : 'oci-platform';
  const imageIndexJson = archiveFormat === 'oci' ? layoutManifest.bytes.toString('utf8') : null;
  let platformManifestBlob = layoutManifest;
  if (archiveFormat === 'oci') {
    const imageIndex = JSON.parse(imageIndexJson);
    const amd64 = imageIndex.manifests?.filter(item => item?.platform?.os === 'linux'
      && item.platform.architecture === 'amd64') ?? [];
    assert.equal(amd64.length, 1, 'reviewed OCI index must contain one linux/amd64 manifest');
    assert.equal(amd64[0].digest, expectedAmd64ManifestDigest,
      'reviewed OCI index amd64 manifest digest must remain exact');
    platformManifestBlob = verifyArchiveBlob(amd64[0]);
  }
  const platformManifestJson = platformManifestBlob.bytes.toString('utf8');
  assert.deepEqual(Buffer.from(platformManifestJson, 'utf8'), platformManifestBlob.bytes,
    'reviewed OCI platform manifest must be UTF-8');
  const platformManifest = JSON.parse(platformManifestJson);
  const configBlob = verifyArchiveBlob(platformManifest.config);
  assert.equal(configBlob.path, `blobs/sha256/${configHex}`,
    'reviewed OCI config descriptor must bind the exact reviewed config');
  const configJson = configBlob.bytes.toString('utf8');
  assert.deepEqual(Buffer.from(configJson, 'utf8'), configBlob.bytes,
    'reviewed OCI config must be UTF-8');
  const diffIds = JSON.parse(configJson).rootfs?.diff_ids;
  assert.equal(Array.isArray(diffIds) && diffIds.length === platformManifest.layers?.length, true,
    'reviewed OCI layers and config DiffIDs must be one-to-one');
  const dockerManifestJson = readEntry('manifest.json');
  const dockerManifest = JSON.parse(dockerManifestJson);
  assert.equal(Array.isArray(dockerManifest) && dockerManifest.length === 1, true,
    'reviewed Docker compatibility manifest must contain exactly one image');
  const archiveEntries = [...entries];
  for (const index of platformManifest.layers.keys()) {
    await verifyArchiveBlobStream({
      record: dockerManifest[0], diffIds, platformLayers: platformManifest.layers, index, archiveEntries,
    });
  }
  return {
    archiveFormat,
    imageMetadata,
    layoutIndexJson,
    imageIndexJson,
    dockerManifestJson,
    platformManifestJson,
    configJson,
  };
};
const psql = (source, options = {}) => docker([
  'exec', '-i', container, 'psql', '-X', '-qAt', '-U', 'supabase_admin', '-d', 'postgres',
  '-v', 'ON_ERROR_STOP=1', '--set', 'VERBOSITY=verbose',
], { ...options, input: source });
const psqlAs = (role, source, options = {}) => docker([
  'exec', '-i', container, 'psql', '-X', '-qAt', '-U', role, '-d', 'postgres',
  '-v', 'ON_ERROR_STOP=1', '--set', 'VERBOSITY=verbose',
], { ...options, input: source });
const scalar = source => psql(source).stdout.trim().split(/\r?\n/).at(-1);
const asRole = (role, source, options = {}) => psql(`set role ${role};\n${source}\nreset role;`, options);
const canonicalShape = () => scalar("select count(*)||':'||min(schedule)||':'||min(command)||':'||min(database)||':'||min(username)||':'||bool_and(active) from cron.job where jobname='process-scheduled-publications-b2'");
const expectedCanonicalShape = '1:* * * * *:select public.wake_scheduled_publications_b2_v1():postgres:postgres:true';
const canonicalValue = value => {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]),
  );
  return value;
};
const canonicalJson = value => JSON.stringify(canonicalValue(value));
const sha256 = value => createHash('sha256').update(value).digest('hex');

let started = false;
let checks = 0;
const equal = (actual, expected, message) => {
  assert.equal(actual, expected, message);
  checks += 1;
};

try {
  scratch = mkdtempSync(join(resolve(tmpdir()), 'nelyon-b2-pg-cron-proof-'));
  imageArchive = join(scratch, 'reviewed-postgres-image.tar');
  docker([
    'run', `--pull=${pullPolicy}`, '--platform', 'linux/amd64', '--network', 'none', '--name', container,
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-d', image,
    '-c', 'shared_preload_libraries=pg_cron', '-c', 'cron.database_name=postgres',
    '-c', 'cron.launch_active_jobs=off',
  ]);
  started = true;

  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const health = docker(['inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}', container], { allowFailure: true });
    if (health.status === 0 && health.stdout.trim() === 'healthy') break;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
  }
  equal(docker(['inspect', '--format', '{{.State.Health.Status}}', container]).stdout.trim(), 'healthy', 'disposable Supabase Postgres must become healthy');
  docker(['image', 'save', '-o', imageArchive, image], { timeout: 5 * 60_000 });
  const imageMetadata = JSON.parse(docker(['image', 'inspect', '--format', '{{json .}}', image]).stdout);
  const identityInput = await reviewedImageArchiveInput(imageMetadata);
  const identity = verifyB2ReviewedPostgresImageIdentity(identityInput);
  const config = JSON.parse(identityInput.configJson);
  const legacyIdentity = verifyB2ReviewedPostgresImageIdentity({
    archiveFormat: 'docker-legacy',
    imageMetadata: { ...imageMetadata, Id: expectedImageId },
    layoutIndexJson: null,
    imageIndexJson: null,
    dockerManifestJson: JSON.stringify([{
      Config: expectedImageId.slice(7) + '.json',
      RepoTags: null,
      Layers: config.rootfs.diff_ids.map((_, index) => `${sha256(`legacy-layer-${index}`)}/layer.tar`),
    }]),
    platformManifestJson: null,
    configJson: identityInput.configJson,
  });
  assert.equal(legacyIdentity.imageId, expectedImageId,
    'Docker legacy archives must bind the same reviewed config bytes');
  assert.throws(() => verifyB2ReviewedPostgresImageIdentity({
    ...identityInput,
    imageMetadata: { ...imageMetadata, RepoDigests: [expectedImageId] },
  }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID',
  'interchanging the OCI index and config identities must fail closed');
  if (identityInput.archiveFormat !== 'docker-legacy') {
    const layoutDigest = JSON.parse(identityInput.layoutIndexJson).manifests[0].digest;
    assert.throws(() => verifyB2ReviewedPostgresImageIdentity({
      ...identityInput,
      layoutIndexJson: identityInput.layoutIndexJson.replace(layoutDigest, expectedImageId),
    }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID',
    'interchanging the OCI layout object and config identities must fail closed');
    assert.throws(() => verifyB2ReviewedPostgresImageIdentity({
      ...identityInput,
      platformManifestJson: identityInput.platformManifestJson.replace(expectedImageId, expectedImageIndexDigest),
    }), error => error?.code === 'B2_AUTHORITY_PREPARATION_INVALID',
    'interchanging the platform config and OCI index identities must fail closed');
  }
  const imageId = identity.imageId;
  assert.equal(imageId, expectedImageId, 'reviewed pg_cron image config must match the pinned digest exactly');

  psql(`
    create extension if not exists pg_cron;
    do $$ begin
      if not exists(select 1 from pg_roles where rolname='other_scheduler') then
        create role other_scheduler login;
      end if;
      if not exists(select 1 from pg_roles where rolname='cli_login_fixture') then
        create role cli_login_fixture login in role postgres;
      end if;
    end $$;
    alter role cli_login_fixture set role to postgres;
    grant usage on schema cron to postgres,other_scheduler;
    grant execute on all functions in schema cron to postgres,other_scheduler;
    grant select on cron.job to postgres;
  `);
  equal(scalar("select extversion from pg_extension where extname='pg_cron'"), '1.6.4', 'proof must use real pg_cron 1.6.4');
  equal(scalar("select rolsuper::text||':'||rolbypassrls::text from pg_roles where rolname='postgres'"), 'false:true', 'hosted-equivalent postgres must be NOSUPERUSER BYPASSRLS');
  equal(scalar("select has_table_privilege('postgres','cron.job','select')::text||':'||has_table_privilege('postgres','cron.job','update')::text"),
    'true:false', 'hosted-equivalent postgres must read cron.job without direct write privileges');
  equal(psqlAs('cli_login_fixture', "select session_user||':'||current_user||':'||pg_has_role(session_user,'postgres','MEMBER')").stdout.trim(),
    'cli_login_fixture:postgres:true', 'temporary CLI login must enter the hosted-equivalent postgres role without superuser');

  psqlAs('cli_login_fixture', activation);
  const firstId = scalar("select jobid from cron.job where jobname='process-scheduled-publications-b2'");
  equal(canonicalShape(), expectedCanonicalShape,
    'fresh activation must create the exact canonical job');

  asRole('postgres', `select cron.alter_job(${firstId},schedule:='0 0 * * *',command:='select false',database:='template1',active:=false);`);
  const unrelatedId = scalar("set role postgres; select cron.schedule('b2-r5-c1-unrelated','15 3 * * *','select 42'); reset role;");
  const unrelatedBefore = scalar(`select row_to_json(j)::text from cron.job j where jobid=${unrelatedId}`);
  psqlAs('cli_login_fixture', activation);
  equal(scalar("select jobid from cron.job where jobname='process-scheduled-publications-b2'"), firstId, 'reconciliation must preserve the canonical job id');
  equal(canonicalShape(), expectedCanonicalShape, 'reconciliation must restore the exact canonical row');
  equal(scalar(`select row_to_json(j)::text from cron.job j where jobid=${unrelatedId}`), unrelatedBefore, 'reconciliation must preserve unrelated jobs byte-for-byte');
  psqlAs('cli_login_fixture', activation);
  equal(scalar("select jobid from cron.job where jobname='process-scheduled-publications-b2'"), firstId, 'replay must remain idempotent');
  equal(canonicalShape(), expectedCanonicalShape, 'replay must preserve the exact canonical row');

  asRole('postgres', `select cron.unschedule(${firstId});`);
  const wrongExecutor = psqlAs('other_scheduler', activation, { allowFailure: true });
  assert.notEqual(wrongExecutor.status, 0, 'a non-postgres effective executor must be rejected');
  assert.match(wrongExecutor.stderr, /publication_scheduler_executor_invalid/);
  equal(scalar("select count(*) from cron.job where jobname='process-scheduled-publications-b2'"), '0', 'wrong executor rejection must not create a job');
  const foreignId = scalar("set role other_scheduler; select cron.schedule('process-scheduled-publications-b2','7 7 * * *','select 7'); reset role;");
  const foreignBefore = scalar(`select row_to_json(j)::text from cron.job j where jobid=${foreignId}`);
  const foreign = asRole('postgres', activation, { allowFailure: true });
  assert.notEqual(foreign.status, 0, 'foreign owner must be rejected');
  assert.match(foreign.stderr, /publication_scheduler_unexpected_owner/);
  equal(scalar(`select row_to_json(j)::text from cron.job j where jobid=${foreignId}`), foreignBefore, 'foreign-owned job must remain unchanged');

  const duplicateId = scalar("set role postgres; select cron.schedule('process-scheduled-publications-b2','8 8 * * *','select 8'); reset role;");
  const duplicateBefore = scalar("select json_agg(row_to_json(j) order by jobid)::text from cron.job j where jobname='process-scheduled-publications-b2'");
  const duplicate = asRole('postgres', activation, { allowFailure: true });
  assert.notEqual(duplicate.status, 0, 'duplicate canonical names must be rejected');
  assert.match(duplicate.stderr, /publication_scheduler_duplicate_job/);
  equal(scalar("select count(*) from cron.job where jobname='process-scheduled-publications-b2'"), '2', 'duplicate rejection must preserve both pre-existing jobs');
  equal(scalar("select json_agg(row_to_json(j) order by jobid)::text from cron.job j where jobname='process-scheduled-publications-b2'"), duplicateBefore,
    'duplicate rejection must preserve both pre-existing rows byte-for-byte');
  assert.ok(Number(duplicateId) > 0);
  checks += 5;

  console.log(`B2_REAL_PG_CRON_PASS ${JSON.stringify({ image, imageId, pgCron: '1.6.4', role: 'postgres:NOSUPERUSER:BYPASSRLS', checks })}`);
  if (process.argv.includes('--authority-evidence')) {
    const core = {
      schemaVersion: 1,
      kind: 'nelyon-b2-real-pg-cron-evidence-v1',
      result: 'VERIFIED',
      mintEligibility: 'PRODUCTION_CRON_COMPONENT',
      provenance: {
        image,
        imageId,
        imageRepoDigest: image,
        imageOs: imageMetadata.Os,
        imageArchitecture: imageMetadata.Architecture,
        imagePlatform: 'linux/amd64',
        pgCronVersion: '1.6.4',
        effectiveRole: 'postgres',
        roleSuperuser: false,
        roleBypassRls: true,
        migrationSha256: sha256(migration),
        activationSha256: sha256(activation),
        databaseNormalization: {
          schemaVersion: 1,
          contract: 'supabase-hosted-primary-database-v1',
          observed: 'postgres',
          normalized: 'postgres',
          exact: true,
        },
      },
      cronRecord: {
        identity: 'process-scheduled-publications-b2',
        schedule: '* * * * *',
        commandSha256: sha256('select public.wake_scheduled_publications_b2_v1()'),
        database: 'postgres',
        username: 'postgres',
        active: true,
      },
    };
    console.log(`B2_REAL_PG_CRON_CAPABILITY ${canonicalJson({
      ...core,
      capabilitySha256: sha256(canonicalJson(core)),
    })}`);
  }
} finally {
  let removed = null;
  try {
    if (started) removed = docker(['rm', '-f', '-v', container], { allowFailure: true, timeout: 30_000 });
  } finally {
    if (scratch !== null) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  if (removed !== null) assert.equal(removed.status, 0, `disposable cleanup failed\n${removed.stderr ?? ''}`);
}
