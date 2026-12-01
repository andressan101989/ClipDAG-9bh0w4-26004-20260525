import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyB2ReviewedPostgresImageIdentity } from './nelyon-b2-authority-preparation.mjs';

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
    encoding: 'utf8',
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
const reviewedImageArchiveInput = imageMetadata => {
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
  const readEntry = path => {
    assert.equal(entries.has(path), true, `reviewed image archive entry missing: ${path}`);
    return run(tarBin, ['-xOf', imageArchive, path], { timeout: 30_000 }).stdout;
  };
  const hasIndex = entries.has('index.json');
  const hasOciLayout = entries.has('oci-layout');
  const hasOciBlobs = [...entries].some(name => name === 'blobs' || name.startsWith('blobs/'));
  assert.equal(hasIndex, hasOciLayout, 'mixed OCI and Docker legacy archive markers are forbidden');
  assert.equal(hasOciLayout, hasOciBlobs, 'mixed OCI and Docker legacy archive markers are forbidden');
  const configHex = expectedImageId.slice(7);
  const reviewedIndexPath = `blobs/sha256/${expectedImageIndexDigest.slice(7)}`;
  const reviewedManifestPath = `blobs/sha256/${expectedAmd64ManifestDigest.slice(7)}`;
  const reviewedConfigPath = `blobs/sha256/${configHex}`;
  const hasReviewedIndexBlob = entries.has(reviewedIndexPath);
  if (hasOciLayout) {
    for (const path of [reviewedManifestPath, reviewedConfigPath]) {
      assert.equal(entries.has(path), true, `reviewed OCI archive entry missing: ${path}`);
    }
  } else {
    assert.equal(entries.has(`${configHex}.json`), true, 'reviewed Docker legacy config entry missing');
  }
  return {
    archiveFormat: hasOciLayout ? (hasReviewedIndexBlob ? 'oci' : 'oci-platform') : 'docker-legacy',
    imageMetadata,
    layoutIndexJson: hasOciLayout ? readEntry('index.json') : null,
    imageIndexJson: hasReviewedIndexBlob ? readEntry(reviewedIndexPath) : null,
    dockerManifestJson: readEntry('manifest.json'),
    platformManifestJson: hasOciLayout ? readEntry(reviewedManifestPath) : null,
    configJson: readEntry(hasOciLayout ? reviewedConfigPath : `${configHex}.json`),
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
  const identityInput = reviewedImageArchiveInput(imageMetadata);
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
    const layoutDigest = identityInput.archiveFormat === 'oci'
      ? expectedImageIndexDigest : expectedAmd64ManifestDigest;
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
    grant select,update on cron.job to postgres;
  `);
  equal(scalar("select extversion from pg_extension where extname='pg_cron'"), '1.6.4', 'proof must use real pg_cron 1.6.4');
  equal(scalar("select rolsuper::text||':'||rolbypassrls::text from pg_roles where rolname='postgres'"), 'false:true', 'hosted-equivalent postgres must be NOSUPERUSER BYPASSRLS');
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
