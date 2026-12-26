import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

// A pinned official PostgreSQL 17 artifact, proved locally on Linux/amd64.
// The container has no external network, published port, host bind or inherited credentials.
const IMAGE = 'postgres@sha256:eee6c6e1b0894fa4fe0075eb054af9fd1cf39a35321c2d4110626cfe506411fb';
const PLATFORM = 'linux/amd64';

export function createWebControlDisposablePostgres(database) {
  assert.match(database, /^[a-z][a-z0-9_]*$/);
  assert.ok(['win32', 'linux'].includes(process.platform), 'Docker proof requires Windows or Linux');
  const docker = process.platform === 'win32'
    ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
    : '/usr/bin/docker';
  const host = process.platform === 'win32'
    ? 'npipe:////./pipe/dockerDesktopLinuxEngine'
    : 'unix:///var/run/docker.sock';
  const proofId = randomUUID();
  const name = 'nelyon-reel-proof-' + proofId;
  // Docker needs the OS environment; only synthetic postgres variables are
  // passed into the container. A caller cannot redirect Docker to a remote host.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(PG|SUPABASE|CLOUDFLARE|GITHUB|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_TLS|DOCKER_CERT_PATH)/i.test(key)) delete env[key];
  }
  const invoke = (args, input) => spawnSync(docker, ['--host', host, ...args], {
    encoding: 'utf8', input, env, windowsHide: true, timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
  });
  const requireSuccess = (result, operation) => {
    assert.equal(result.status, 0, operation + ': ' + (result.error?.message ?? result.stderr ?? ''));
    return result.stdout.trim();
  };
  let containerId = null;
  async function start() {
    const result = invoke([
      'run', '--detach', '--rm', '--name', name, '--label', 'nelyon.reel.proof=' + proofId,
      '--network', 'none', '--platform', PLATFORM, '--pull', 'missing',
      '--env', 'POSTGRES_HOST_AUTH_METHOD=trust', '--env', 'POSTGRES_DB=' + database, IMAGE,
    ]);
    containerId = requireSuccess(result, 'start isolated PostgreSQL');
    assert.match(containerId, /^[0-9a-f]{64}$/);
    const hostConfig = JSON.parse(requireSuccess(invoke(['inspect', '--format', '{{json .HostConfig}}', containerId]), 'inspect isolated PostgreSQL'));
    assert.equal(hostConfig.NetworkMode, 'none');
    assert.equal(Object.keys(hostConfig.PortBindings ?? {}).length, 0);
    assert.equal(hostConfig.Binds?.length ?? 0, 0);
    // The temporary entrypoint server only listens on its Unix socket.
    // Wait for the final server on container-local TCP before sending fixtures.
    for (let attempt = 0; attempt < 90; attempt++) {
      const ready = invoke(['exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', database]);
      if (ready.status === 0) {
        const version = sql("select current_setting('server_version_num')");
        assert.match(version.stdout.trim(), /^17[0-9]{4}$/);
        return;
      }
      await setTimeout(1000);
    }
    throw new Error('isolated PostgreSQL did not become ready');
  }
  function sql(source, allowFailure = false) {
    assert.ok(containerId, 'isolated PostgreSQL not started');
    const result = invoke([
      'exec', '-i', containerId, 'psql', '-X', '--no-password', '-qAt',
      '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1',
    ], source);
    if (!allowFailure) requireSuccess(result, 'psql failed');
    return result;
  }
  function stop() {
    // Reconcile even when docker run's response was lost; never delete an
    // unrelated name. The random label must match before removing the ID.
    const list = () => requireSuccess(invoke([
      'container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'label=nelyon.reel.proof=' + proofId,
    ]), 'list own proof container');
    const ids = list().split(/\r?\n/).filter(Boolean);
    assert.ok(ids.length <= 1, 'ambiguous proof container');
    if (ids.length) {
      assert.match(ids[0], /^[0-9a-f]{64}$/);
      if (containerId !== null) assert.equal(ids[0], containerId);
      requireSuccess(invoke(['rm', '--force', ids[0]]), 'remove own isolated PostgreSQL');
    }
    assert.equal(list(), '', 'isolated PostgreSQL container still exists');
    containerId = null;
  }
  return { start, sql, stop };
}
