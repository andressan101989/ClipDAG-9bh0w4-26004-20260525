// Isolated operational proof for the B2 passive scheduler. The database and
// callback share a Docker-internal network, so no provider or production
// endpoint can be reached. The callback executes the reviewed Edge entrypoint
// and worker bytes; only its Supabase transport is adapted to disposable SQL.
import assert from 'node:assert/strict';
import { randomUUID, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, win32, posix } from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import vm from 'node:vm';
import pg from 'pg';
import ts from 'typescript';

const repository = resolve(import.meta.dirname, '../..');
const migrationPath = resolve(repository,
  'supabase/migrations/20261108061946_web_control_centers_b2_scheduled_publishing.sql');
const edgePath = resolve(repository, 'supabase/functions/process-scheduled-publications/index.ts');
const workerPath = resolve(repository, 'supabase/functions/process-scheduled-publications/worker.ts');
const reviewedPostgres = 'public.ecr.aws/supabase/postgres@sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453';
const callbackImage = 'node@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20';
const pullPolicy = process.env.NELYON_B2_REVIEWED_PROOF === '1' ? 'always' : 'never';
const dispatchSecret = 'd'.repeat(32);
const publishableKey = 'publishable-disposable-key';

function loadTypeScript(path, imports = {}, globals = {}) {
  const exports = {};
  const source = readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(js, {
    exports,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `unexpected callback import: ${name}`);
      return imports[name];
    },
    Uint8Array, AbortController, AbortSignal, Request, Response, TextEncoder, TextDecoder,
    crypto: globalThis.crypto, setTimeout, clearTimeout, ...globals,
  }, { filename: path });
  return exports;
}

async function callbackMode() {
  const pool = new pg.Pool({
    host: process.env.B2_DB_HOST,
    port: 5432,
    user: 'service_role',
    database: 'postgres',
    max: 2,
  });
  const rpc = async (name, args) => {
    if (name === 'reconcile_publication_schedules_v1') {
      return { data: { recovered: 0, released: 0 }, error: null };
    }
    if (name === 'claim_publication_schedules_v1') return { data: [], error: null };
    let client;
    try {
      client = await pool.connect();
    } catch (error) {
      console.error(`B2_CALLBACK_RPC_ERROR ${JSON.stringify({ name, code: error?.code ?? 'connection_failed' })}`);
      throw error;
    }
    try {
      await client.query('begin');
      const query = name === 'begin_publication_scheduler_tick_b2_v1'
        ? ['select public.begin_publication_scheduler_tick_b2_v1($1::uuid) as value', [args.p_request_id]]
        : name === 'complete_publication_scheduler_tick_b2_v1'
          ? ['select public.complete_publication_scheduler_tick_b2_v1($1::uuid,$2::jsonb,$3::text) as value',
            [args.p_request_id, args.p_counters === null ? null : JSON.stringify(args.p_counters), args.p_error_code]]
          : null;
      assert.ok(query, `unexpected callback RPC: ${name}`);
      const result = await client.query(query[0], query[1]);
      await client.query('commit');
      return { data: result.rows[0].value, error: null };
    } catch (error) {
      try { await client.query('rollback'); } catch { /* disposable cleanup owns the connection */ }
      console.error(`B2_CALLBACK_RPC_ERROR ${JSON.stringify({
        name, code: error?.code ?? 'query_failed',
        message: typeof error?.message === 'string' && /^[a-z0-9_ ]{1,96}$/i.test(error.message)
          ? error.message : 'database_unavailable',
      })}`);
      return { data: null, error: { message: error instanceof Error ? error.message : 'database_unavailable' } };
    } finally {
      client.release();
    }
  };
  const db = { rpc };
  const worker = loadTypeScript(workerPath);
  let handler;
  loadTypeScript(edgePath, {
    '../_shared/mediaAuth.ts': { admin: () => db },
    '../_shared/messagePush.ts': {
      timingSafeEqual: (left, right) => {
        const a = Buffer.from(left);
        const b = Buffer.from(right);
        return a.length === b.length && nodeTimingSafeEqual(a, b);
      },
    },
    '../_shared/r2.ts': {
      getObjectBytes: async () => { throw new Error('unexpected_provider_read'); },
      putObjectIfAbsent: async () => { throw new Error('unexpected_provider_write'); },
    },
    './worker.ts': worker,
  }, {
    Deno: {
      env: { get: name => ({
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-disposable-key',
        CALL_DISPATCH_SECRET: dispatchSecret,
      })[name] },
      serve: value => { handler = value; },
    },
  });
  assert.equal(typeof handler, 'function');
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const request = new Request(`http://callback:8787${incoming.url ?? '/'}`, {
        method: incoming.method,
        headers: incoming.headers,
        body: body.length === 0 ? undefined : body,
      });
      const response = await handler(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      outgoing.end('{"error":"callback_unavailable"}');
    }
  });
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(8787, '0.0.0.0', accept);
  });
  console.log('B2_PASSIVE_CALLBACK_READY');
  const close = async () => {
    await new Promise(accept => server.close(accept));
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}

function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing migration function ${signature}`);
  const tail = source.slice(start);
  const opening = /\bas\s+(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/i.exec(tail);
  assert.ok(opening, `missing function body for ${signature}`);
  const end = tail.indexOf(opening[1], opening.index + opening[0].length);
  assert.ok(end >= 0, `unterminated function body for ${signature}`);
  return tail.slice(0, tail.indexOf(';', end + opening[1].length) + 1);
}

function dockerBinary() {
  const path = process.platform === 'win32'
    ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
    : '/usr/bin/docker';
  assert.equal(existsSync(path), true, 'fixed Docker executable is required');
  return path;
}

function docker(args, options = {}) {
  const result = spawnSync(dockerBinary(), args, {
    encoding: 'utf8', windowsHide: true, timeout: options.timeout ?? 60_000,
    input: options.input,
  });
  if (!options.allowFailure) {
    assert.equal(result.status, 0, `docker ${args[0]} failed\n${result.stdout}\n${result.stderr}`);
  }
  return result;
}

async function waitUntil(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) { last = error; }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 500));
  }
  throw new Error(`${message}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

async function proofMode() {
  const suffix = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const network = `nelyon-b2-passive-${suffix}`;
  const database = `nelyon-b2-passive-db-${suffix}`;
  const callback = `nelyon-b2-passive-callback-${suffix}`;
  let startedDatabase = false;
  let startedCallback = false;
  let createdNetwork = false;
  try {
    docker(['network', 'create', '--internal', network]);
    createdNetwork = true;
    docker([
      'run', `--pull=${pullPolicy}`, '--platform', 'linux/amd64', '--network', network,
      '--network-alias', 'db', '--name', database,
      '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-d', reviewedPostgres,
      '-c', 'shared_preload_libraries=pg_cron,pg_net',
      '-c', 'listen_addresses=*',
      '-c', 'cron.database_name=postgres', '-c', 'cron.use_background_workers=on',
      '-c', 'pg_net.database_name=postgres',
    ]);
    startedDatabase = true;
    await waitUntil(() => {
      const result = docker(['inspect', '--format',
        '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}', database],
      { allowFailure: true });
      return result.status === 0 && result.stdout.trim() === 'healthy';
    }, 45_000, 'disposable database did not become healthy');
    const psqlAs = (user, source) => docker([
      'exec', '-i', database, 'psql', '-X', '--no-password', '-qAt',
      '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1',
    ], { input: source, timeout: 60_000 }).stdout.trim();
    const psql = source => psqlAs('postgres', source);
    const psqlAdmin = source => psqlAs('supabase_admin', source);

    const migration = readFileSync(migrationPath, 'utf8');
    const table = migration.match(/create table private\.publication_scheduler_ticks_b2\s*\([\s\S]*?create index publication_scheduler_ticks_b2_retention_idx[\s\S]*?;/i)?.[0];
    const acl = migration.match(/alter function public\.begin_publication_scheduler_tick_b2_v1\(uuid\) owner to postgres;[\s\S]*?to service_role;/i)?.[0];
    const wakeAcl = migration.match(/alter function public\.wake_scheduled_publications_b2_v1\(\) owner to postgres;[\s\S]*?from public,anon,authenticated,service_role;/i)?.[0];
    const activation = migration.match(/do \$activation\$[\s\S]*?\$activation\$;/i)?.[0];
    assert.ok(table && acl && wakeAcl && activation, 'exact passive scheduler migration sections must remain extractable');
    psqlAdmin(`
      create schema if not exists extensions;
      create extension if not exists pgcrypto with schema extensions;
      create extension if not exists pg_cron;
      create extension if not exists pg_net;
      drop extension if exists supabase_vault cascade;
      create schema if not exists vault;
      create table vault.decrypted_secrets(name text primary key,decrypted_secret text not null);
      revoke all on vault.decrypted_secrets from public;
      grant select on vault.decrypted_secrets to postgres;
      do $$ begin
        if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
        if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
        if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
      end $$;
      alter role service_role login;
      set role postgres;
      create schema if not exists private;
      ${table}
      alter table private.publication_scheduler_ticks_b2 enable row level security;
      alter table private.publication_scheduler_ticks_b2 force row level security;
      revoke all on private.publication_scheduler_ticks_b2 from public,anon,authenticated,service_role;
      ${extractFunction(migration, 'create function private.require_publication_service_v1()')}
      ${extractFunction(migration, 'create function public.begin_publication_scheduler_tick_b2_v1(p_request_id uuid)')}
      ${extractFunction(migration, 'create function public.complete_publication_scheduler_tick_b2_v1(')}
      ${acl}
      ${extractFunction(migration, 'create or replace function public.wake_scheduled_publications_b2_v1()')}
      ${wakeAcl}
      reset role;
    `);
    psqlAdmin(`insert into vault.decrypted_secrets(name,decrypted_secret) values
      ('call_dispatch_project_url','http://callback:8787'),
      ('call_dispatch_publishable_key','${publishableKey}'),
      ('call_dispatch_secret','${dispatchSecret}');`);

    const hostRepository = process.platform === 'win32'
      ? win32.resolve(repository) : posix.resolve(repository);
    docker([
      'run', `--pull=${pullPolicy}`, '--network', network, '--network-alias', 'callback',
      '--name', callback, '-e', 'B2_DB_HOST=db', '-v', `${hostRepository}:/repo:ro`,
      '-w', '/repo', '-d', callbackImage, 'node',
      '/repo/tests/fixtures/nelyonB2PassiveCronDisposable.mjs', '--callback',
    ]);
    startedCallback = true;
    await waitUntil(() => docker(['logs', callback], { allowFailure: true }).stdout.includes('B2_PASSIVE_CALLBACK_READY'),
      30_000, 'disposable callback did not become ready');

    const after = new Date().toISOString();
    psql(activation);
    const jobId = psql("select jobid::text from cron.job where jobname='process-scheduled-publications-b2';");
    assert.match(jobId, /^[1-9][0-9]*$/);
    try {
      const convergence = await waitUntil(() => {
        const result = psql(`select pg_catalog.concat_ws('|',t.state,
          case when exists(select 1 from net._http_response h where h.id=t.net_request_id) then 'true' else 'false' end,
          case when exists(select 1 from cron.job_run_details d where d.jobid=t.cron_job_id
            and d.job_pid=t.cron_backend_pid and d.status='succeeded') then 'true' else 'false' end,
          coalesce((select h.status_code::text from net._http_response h where h.id=t.net_request_id),''),
          coalesce((select case when not h.timed_out and h.error_msg is null then 'true' else 'false' end
            from net._http_response h where h.id=t.net_request_id),'false'))
          from private.publication_scheduler_ticks_b2 t
          where t.dispatched_at>'${after}'::timestamptz order by t.dispatched_at desc limit 1;`);
        if (result === 'completed_empty|true|true|200|true') return 'verified';
        if (/^[^|]+\|true\|true\|/u.test(result)) return `failed:${result}`;
        return null;
      }, 90_000, 'natural cron, HTTP callback and worker completion did not converge');
      assert.equal(convergence, 'verified', `passive callback failed: ${convergence}`);
    } catch (error) {
      const state = {
        job: psql(`select pg_catalog.row_to_json(j)::text from cron.job j where j.jobid=${jobId};`),
        runs: psql(`select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'runid',d.runid,'status',d.status,'start',d.start_time,'end',d.end_time,
          'message',d.return_message) order by d.runid),'[]'::jsonb)::text
          from cron.job_run_details d where d.jobid=${jobId};`),
        ticks: psql(`select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'state',t.state,'dispatchedAt',t.dispatched_at,'startedAt',t.started_at,'finishedAt',t.finished_at,
          'errorCode',t.error_code) order by t.dispatched_at),'[]'::jsonb)::text
          from private.publication_scheduler_ticks_b2 t;`),
        http: psql(`select pg_catalog.jsonb_build_object('responses',pg_catalog.count(*),
          'successes',pg_catalog.count(*) filter(where h.status_code=200 and h.error_msg is null and not h.timed_out),
          'status',pg_catalog.min(h.status_code),'timedOut',pg_catalog.bool_or(h.timed_out),
          'error',pg_catalog.min(h.error_msg),'content',pg_catalog.min(case when pg_catalog.octet_length(h.content)<=512 then h.content end))::text
          from net._http_response h;`),
        callback: (() => {
          const logs = docker(['logs', callback], { allowFailure: true });
          return `${logs.stdout}\n${logs.stderr}`.trim();
        })(),
      };
      console.error(`B2_PASSIVE_CRON_DIAGNOSTIC ${JSON.stringify(state)}`);
      throw error;
    }

    const { B2_RELEASE_CRON_OPERATION_SQL, verifyB2ReleaseCronOperation } = await import('../../scripts/nelyon-production-snapshot-adapter.mjs');
    const operationSql = B2_RELEASE_CRON_OPERATION_SQL.replace(/\$1/g, `'${jobId}'`).replace(/\$2/g, `'${after}'`)
      .replace(/;\s*$/, '');
    const observed = psql(`select pg_catalog.row_to_json(observed)::text from (${operationSql}) observed;`);
    let evidence;
    try {
      evidence = verifyB2ReleaseCronOperation(observed ? [JSON.parse(observed)] : [], { jobId, after });
    } catch (error) {
      console.error(`B2_PASSIVE_OPERATION_DIAGNOSTIC ${observed}`);
      throw error;
    }
    assert.equal(evidence.status, 'completed_empty');
    assert.equal(evidence.publicationObserved, false);
    assert.deepEqual(evidence.counts, { claimed: 0, published: 0, retried: 0, terminal: 0, stale: 0 });
    assert.equal(psql(`select pg_catalog.count(*) from information_schema.columns
      where table_schema='private' and table_name='publication_scheduler_ticks_b2'
        and column_name~*'(secret|header|body|token)';`), '0');
    console.log(`B2_PASSIVE_CRON_DISPOSABLE_PASS ${JSON.stringify({
      pgCron: '1.6.4', pgNet: '0.20.3', runtime: 'background_worker',
      status: evidence.status, publicationObserved: evidence.publicationObserved,
      exactCronMatches: 1, exactHttpMatches: 1,
    })}`);
  } finally {
    if (startedCallback) docker(['rm', '-f', callback], { allowFailure: true });
    if (startedDatabase) docker(['rm', '-f', database], { allowFailure: true });
    if (createdNetwork) docker(['network', 'rm', network], { allowFailure: true });
  }
}

if (process.argv.includes('--callback')) await callbackMode();
else await proofMode();
