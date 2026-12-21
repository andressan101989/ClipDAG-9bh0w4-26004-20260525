begin;

-- C2 is deliberately non-activatable. A later, separately reviewed migration
-- must replace both fixed checks and the fail-closed policy function after the
-- missing provider/publication/lifecycle boundary has been proven.
create table private.publication_reel_schedule_policy (
  singleton boolean primary key default true check (singleton),
  activation_state text not null default 'not_proven'
    check (activation_state = 'not_proven'),
  publication_boundary_enabled boolean not null default false
    check (publication_boundary_enabled = false),
  capability text not null default 'stream_require_signed_urls_transition'
    check (capability = 'stream_require_signed_urls_transition'),
  adapter_version integer not null default 1 check (adapter_version = 1),
  max_active_schedules_per_owner integer not null default 5
    check (max_active_schedules_per_owner between 1 and 10),
  max_reconciliation_attempts integer not null default 5
    check (max_reconciliation_attempts between 1 and 10),
  evidence_digest text not null default repeat('0',64)
    check (evidence_digest ~ '^[0-9a-f]{64}$'),
  reviewed_at timestamptz not null default pg_catalog.clock_timestamp()
);
insert into private.publication_reel_schedule_policy(
  singleton,activation_state,publication_boundary_enabled,capability,
  adapter_version,max_active_schedules_per_owner,max_reconciliation_attempts
) values (
  true,'not_proven',false,'stream_require_signed_urls_transition',1,5,5
);

-- Reel external state is not representable as an ordinary retryable provider
-- failure. The schedule becomes observation-only until the exact operation is
-- reconciled; generic claim/retry paths never select this state.
alter table private.publication_schedules
  drop constraint publication_schedules_state_check;
alter table private.publication_schedules
  add constraint publication_schedules_state_check check (state in (
    'scheduled','claimed','materializing','publishing','published',
    'retryable_failed','terminal_failed','cancelled','reconcile_pending'
  ));
drop index private.publication_schedules_active_draft_idx;
create unique index publication_schedules_active_draft_idx
  on private.publication_schedules(draft_id)
  where state in (
    'scheduled','claimed','materializing','publishing',
    'retryable_failed','reconcile_pending'
  );

create table private.publication_schedule_stream_operations (
  operation_id uuid primary key,
  schedule_id uuid not null references private.publication_schedules(id),
  generation bigint not null check (generation > 0),
  source_asset_id uuid not null,
  source_generation integer not null check (source_generation > 0),
  source_fingerprint text not null check (source_fingerprint ~ '^[0-9a-f]{64}$'),
  desired_require_signed_urls boolean not null default false
    check (desired_require_signed_urls = false),
  state text not null default 'reserved' check (state in (
    'reserved','external_pending','external_observed',
    'outcome_unknown','reconcile_pending','abandoned'
  )),
  claim_token_hash text not null check (claim_token_hash ~ '^[0-9a-f]{64}$'),
  reconcile_token_hash text check (reconcile_token_hash ~ '^[0-9a-f]{64}$'),
  reconcile_expires_at timestamptz,
  reconciliation_attempt_count integer not null default 0
    check (reconciliation_attempt_count between 0 and 10),
  observed_require_signed_urls boolean,
  observed_at timestamptz,
  last_error_code text check (last_error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint publication_schedule_stream_operations_schedule_generation_key
    unique(schedule_id,generation),
  constraint publication_schedule_stream_operations_source_asset_fkey
    foreign key(source_asset_id) references public.video_assets(id)
);

-- A new schedule row cannot operate on the same physical Stream identity while
-- an older schedule/generation has any unresolved external outcome.
create unique index publication_schedule_stream_operations_unresolved_source_idx
  on private.publication_schedule_stream_operations(source_asset_id)
  where state in (
    'reserved','external_pending','external_observed',
    'outcome_unknown','reconcile_pending'
  );
create index publication_schedule_stream_operations_reconcile_idx
  on private.publication_schedule_stream_operations(updated_at,operation_id)
  where state in ('external_pending','outcome_unknown','reconcile_pending');
create index publication_schedule_stream_operations_reserved_idx
  on private.publication_schedule_stream_operations(updated_at,operation_id)
  where state='reserved';

-- An exact reconciliation request remains replayable after its transaction
-- commits, even when the HTTP response is lost or a later observation lease is
-- issued. Provider identity and the observation stay private.
create table private.publication_schedule_stream_reconcile_receipts (
  operation_id uuid not null references private.publication_schedule_stream_operations(operation_id),
  reconcile_token_hash text not null
    check (reconcile_token_hash ~ '^[0-9a-f]{64}$'),
  request_fingerprint text not null
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  result jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key(operation_id,reconcile_token_hash)
);

create table private.publication_schedule_stream_events (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  operation_id uuid not null references private.publication_schedule_stream_operations(operation_id),
  schedule_id uuid not null references private.publication_schedules(id),
  generation bigint not null check (generation > 0),
  state text not null check (state in (
    'reserved','external_pending','external_observed',
    'outcome_unknown','reconcile_pending','abandoned'
  )),
  event text not null check (event ~ '^[a-z][a-z0-9_]{0,63}$'),
  error_code text check (error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  observed_require_signed_urls boolean,
  dedupe_key text not null unique,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table private.publication_reel_schedule_policy enable row level security;
alter table private.publication_reel_schedule_policy force row level security;
alter table private.publication_schedule_stream_operations enable row level security;
alter table private.publication_schedule_stream_operations force row level security;
alter table private.publication_schedule_stream_reconcile_receipts enable row level security;
alter table private.publication_schedule_stream_reconcile_receipts force row level security;
alter table private.publication_schedule_stream_events enable row level security;
alter table private.publication_schedule_stream_events force row level security;
revoke all on private.publication_reel_schedule_policy,
  private.publication_schedule_stream_operations,
  private.publication_schedule_stream_reconcile_receipts,
  private.publication_schedule_stream_events
  from public,anon,authenticated,service_role;

create trigger publication_schedule_stream_events_immutable
before update or delete on private.publication_schedule_stream_events
for each row execute function private.guard_publication_schedule_audit_v1();
create trigger publication_schedule_stream_reconcile_receipts_immutable
before update or delete on private.publication_schedule_stream_reconcile_receipts
for each row execute function private.guard_publication_schedule_audit_v1();

create function private.require_publication_reel_schedule_policy_v1()
returns private.publication_reel_schedule_policy
language plpgsql
stable
security invoker
set search_path=''
as $function$
declare v_policy private.publication_reel_schedule_policy;
begin
  select policy.* into v_policy
  from private.publication_reel_schedule_policy policy
  where policy.singleton;
  if not found
     or v_policy.activation_state <> 'not_proven'
     or v_policy.publication_boundary_enabled
     or v_policy.capability <> 'stream_require_signed_urls_transition'
     or v_policy.adapter_version <> 1 then
    raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
  end if;
  -- The shipped C2 contract has no enabling state. Even a valid row is a
  -- durable statement that the external publication boundary is not proven.
  raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
end;
$function$;

create function private.publication_reel_source_fingerprint_v1(
  p_draft_id uuid,
  p_asset public.video_assets
) returns text
language sql
stable
security invoker
set search_path=''
as $function$
  select pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      p_draft_id,p_asset.id,p_asset.owner_id,p_asset.provider,p_asset.purpose,
      p_asset.visibility,p_asset.status,p_asset.cloudflare_uid,p_asset.mime_type,
      p_asset.size_bytes,p_asset.duration_seconds,p_asset.max_duration_seconds,
      p_asset.ready_at,
      p_asset.lifecycle_contract_version,p_asset.publication_draft_generation,
      p_asset.provider_metadata->>'require_signed_urls',
      (select pg_catalog.jsonb_build_array(
        link.entity_type,link.entity_id,link.slot,link.position,link.owner_id
      ) from public.video_asset_links link
      where link.asset_id=p_asset.id and link.entity_type='publication_draft'
        and link.entity_id=p_draft_id and link.slot='media' and link.position=0)
    )::text,'UTF8'
  ),'sha256'),'hex')
$function$;

-- This private helper defines and proves the future source contract without
-- creating an owner-visible activation path.
create function private.require_publication_reel_source_v1(
  p_actor uuid,
  p_draft_id uuid,
  p_schedule_id uuid default null,
  p_generation bigint default null
) returns jsonb
language plpgsql
security invoker
set search_path=''
as $function$
declare
  v_draft private.publication_drafts;
  v_asset public.video_assets;
  v_count integer;
begin
  if p_actor is null or p_draft_id is null then
    raise exception using errcode='42501',message='publication_reel_schedule_source_invalid';
  end if;
  select draft.* into v_draft from private.publication_drafts draft
  where draft.id=p_draft_id and draft.owner_id=p_actor for update;
  if not found or v_draft.kind<>'reel' or v_draft.state<>'draft' then
    raise exception using errcode='42501',message='publication_reel_schedule_source_invalid';
  end if;
  select pg_catalog.count(*) into v_count
  from public.video_asset_links link
  where link.entity_type='publication_draft' and link.entity_id=p_draft_id
    and link.slot='media' and link.position=0;
  if v_count<>1 then
    raise exception using errcode='55000',message='publication_reel_schedule_source_invalid';
  end if;
  select asset.* into strict v_asset
  from public.video_asset_links link
  join public.video_assets asset on asset.id=link.asset_id
  where link.entity_type='publication_draft' and link.entity_id=p_draft_id
    and link.slot='media' and link.position=0
  for update of asset;
  if v_asset.owner_id<>p_actor
     or v_asset.provider<>'cloudflare_stream'
     or v_asset.purpose<>'publication_draft_video'
     or v_asset.visibility<>'private'
     or v_asset.status<>'ready'
     or v_asset.cloudflare_uid is null or pg_catalog.btrim(v_asset.cloudflare_uid)=''
     or v_asset.ready_at is null
     or v_asset.publication_draft_generation is null
     or v_asset.publication_draft_generation<1
     or v_asset.duration_seconds is null or v_asset.duration_seconds<=0
     or v_asset.duration_seconds>v_asset.max_duration_seconds
     or v_asset.max_duration_seconds<>60
     or v_asset.size_bytes not between 1 and 200000000
     or coalesce((v_asset.provider_metadata->>'require_signed_urls')::boolean,false) is not true
     or v_asset.hls_url is not null or v_asset.dash_url is not null
     or v_asset.thumbnail_url is not null then
    raise exception using errcode='55000',message='publication_reel_schedule_source_invalid';
  end if;
  if exists(
    select 1 from private.publication_schedule_stream_operations operation
    where operation.source_asset_id=v_asset.id
      and operation.state in (
        'reserved','external_pending','external_observed',
        'outcome_unknown','reconcile_pending'
      )
      and (p_schedule_id is null or p_generation is null
        or operation.schedule_id<>p_schedule_id
        or operation.generation<>p_generation)
  ) then
    raise exception using errcode='55000',message='publication_reel_schedule_source_busy';
  end if;
  return pg_catalog.jsonb_build_object(
    'asset_id',v_asset.id,
    'source_generation',v_asset.publication_draft_generation,
    'source_fingerprint',private.publication_reel_source_fingerprint_v1(p_draft_id,v_asset),
    'provider_reference',v_asset.cloudflare_uid,
    'size_bytes',v_asset.size_bytes,
    'duration_seconds',v_asset.duration_seconds
  );
end;
$function$;

create function private.lock_publication_reel_schedule_owner_v1(
  p_owner_id uuid
) returns void
language plpgsql
security invoker
set search_path=''
as $function$
begin
  if p_owner_id is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-reel-schedule-owner:'||p_owner_id::text,0
  ));
end;
$function$;

create function private.require_publication_reel_schedule_capacity_v1(
  p_owner_id uuid,
  p_draft_id uuid
) returns void
language plpgsql
security invoker
set search_path=''
as $function$
declare
  v_policy private.publication_reel_schedule_policy;
  v_count integer;
begin
  if p_owner_id is null or p_draft_id is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  perform private.lock_publication_reel_schedule_owner_v1(p_owner_id);
  select policy.* into strict v_policy
  from private.publication_reel_schedule_policy policy where policy.singleton;
  select pg_catalog.count(*) into v_count
  from private.publication_schedules schedule
  join private.publication_drafts draft on draft.id=schedule.draft_id
  where schedule.owner_id=p_owner_id and draft.kind='reel'
    and schedule.draft_id is distinct from p_draft_id
    and schedule.state in (
      'scheduled','claimed','materializing','publishing',
      'retryable_failed','reconcile_pending'
    );
  if v_count>=v_policy.max_active_schedules_per_owner then
    raise exception using errcode='54000',message='publication_reel_schedule_limit';
  end if;
end;
$function$;

-- Extend the existing draft gate so an observation-only Reel schedule remains
-- serialized with owner edits/deletion and any future scheduling attempt.
create or replace function private.lock_publication_draft_v1(p_draft_id uuid)
returns void language plpgsql security invoker set search_path='' as $function$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-draft-gate:'||p_draft_id::text,0
  ));
  perform schedule.id from private.publication_schedules schedule
  where schedule.draft_id=p_draft_id and schedule.state in (
    'scheduled','claimed','materializing','publishing',
    'retryable_failed','reconcile_pending'
  ) order by schedule.id for update;
end;
$function$;

-- Preserve the C1 defense-in-depth trigger. Photo/carousel are unchanged; a
-- Reel insert cannot pass C2 because the publication boundary is fixed OFF.
create or replace function private.guard_publication_schedule_draft_kind_c1()
returns trigger language plpgsql security definer set search_path='' as $function$
declare v_kind text;
begin
  if tg_op='UPDATE' and (
    new.draft_id is distinct from old.draft_id
    or new.owner_id is distinct from old.owner_id
  ) then
    raise exception using errcode='23514',message='publication_asset_set_invalid';
  end if;
  select draft.kind into v_kind from private.publication_drafts draft
  where draft.id=new.draft_id for key share;
  if not found then
    raise exception using errcode='23514',message='publication_asset_set_invalid';
  end if;
  if v_kind in ('photo','carousel') then return new; end if;
  if v_kind='reel' and tg_op='UPDATE' then
    return new;
  end if;
  if v_kind='reel' then
    perform private.require_publication_reel_schedule_policy_v1();
    perform private.require_publication_reel_schedule_capacity_v1(new.owner_id,new.draft_id);
    perform private.require_publication_reel_source_v1(
      new.owner_id,new.draft_id,null,null
    );
    return new;
  end if;
  raise exception using errcode='23514',message='publication_asset_set_invalid';
end;
$function$;

-- An unresolved external operation retains the exact C1 draft link. Draft
-- deletion therefore rolls back before MEDIA-C1 can claim the physical asset.
create function private.guard_publication_draft_video_operation_retention_v1()
returns trigger language plpgsql security definer set search_path='' as $function$
begin
  if tg_op in ('DELETE','UPDATE')
     and old.entity_type='publication_draft'
     and exists(
       select 1 from private.publication_schedule_stream_operations operation
       where operation.source_asset_id=old.asset_id
         and operation.state in (
           'reserved','external_pending','external_observed',
           'outcome_unknown','reconcile_pending'
         )
     ) then
    raise exception using errcode='55000',message='publication_reel_schedule_asset_in_use';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$function$;
create trigger publication_draft_video_operation_retention_c2
before delete or update on public.video_asset_links
for each row execute function private.guard_publication_draft_video_operation_retention_v1();

-- Keep the B2 owner command body byte-for-byte for image drafts and interpose a
-- narrow Reel policy boundary. Cancellation remains available for any durable
-- synthetic/future Reel schedule so users are never trapped by deactivation.
alter function private.execute_publication_schedule_command_v1(
  text,uuid,bigint,uuid,timestamp,text,integer
) rename to execute_publication_schedule_command_b2_core_v1;

-- This helper acquires only the canonical gates needed to discover an exact
-- owner-command replay. The unchanged B2 core remains the sole authority for
-- fingerprint validation and receipt projection; it is called only when a
-- receipt already exists, so this helper can never create a schedule.
create function private.publication_schedule_command_replay_v1(
  p_operation text,
  p_target_id uuid,
  p_expected_revision bigint,
  p_client_command_id uuid,
  p_local_scheduled_at timestamp,
  p_timezone_name text,
  p_utc_offset_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path=''
as $function$
declare
  v_actor uuid:=auth.uid();
  v_gate_draft uuid;
begin
  if v_actor is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  if p_operation is null or p_operation not in ('schedule','reschedule','cancel','retry')
     or p_target_id is null or p_client_command_id is null
     or p_expected_revision is null or p_expected_revision<1 then
    raise exception using errcode='22023',message='publication_schedule_input_invalid';
  end if;
  if p_operation='schedule' then
    v_gate_draft:=p_target_id;
  else
    select schedule.draft_id into v_gate_draft
    from private.publication_schedules schedule
    where schedule.id=p_target_id and schedule.owner_id=v_actor;
  end if;
  perform private.lock_publication_draft_v1(v_gate_draft);
  perform private.lock_publication_reel_schedule_owner_v1(v_actor);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-schedule-command:'||v_actor::text||':'||p_client_command_id::text,0
  ));
  if exists(
    select 1 from private.publication_schedule_commands command
    where command.owner_id=v_actor and command.command_id=p_client_command_id
  ) then
    return private.execute_publication_schedule_command_b2_core_v1(
      p_operation,p_target_id,p_expected_revision,p_client_command_id,
      p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
    );
  end if;
  return null;
end;
$function$;

create function private.execute_publication_schedule_command_v1(
  p_operation text,
  p_target_id uuid,
  p_expected_revision bigint,
  p_client_command_id uuid,
  p_local_scheduled_at timestamp,
  p_timezone_name text,
  p_utc_offset_minutes integer
) returns jsonb
language plpgsql
security invoker
set search_path=''
as $function$
declare
  v_actor uuid:=auth.uid();
  v_kind text;
  v_draft_id uuid;
  v_state text;
  v_operation_id uuid;
  v_operation_state text;
  v_generation bigint;
  v_replay jsonb;
  v_result jsonb;
begin
  if v_actor is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  if p_operation='schedule' then
    v_draft_id:=p_target_id;
    select draft.kind into v_kind from private.publication_drafts draft
    where draft.id=p_target_id and draft.owner_id=v_actor;
  else
    select schedule.draft_id,schedule.state,schedule.generation,draft.kind
      into v_draft_id,v_state,v_generation,v_kind
    from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where schedule.id=p_target_id and schedule.owner_id=v_actor;
  end if;
  if v_kind='reel' then
    v_replay:=private.publication_schedule_command_replay_v1(
      p_operation,p_target_id,p_expected_revision,p_client_command_id,
      p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
    );
    if v_replay is not null then return v_replay; end if;
    if p_operation='cancel' then
      v_result:=private.execute_publication_schedule_command_b2_core_v1(
        p_operation,p_target_id,p_expected_revision,p_client_command_id,
        p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
      );
      select operation.operation_id,operation.state
        into v_operation_id,v_operation_state
      from private.publication_schedule_stream_operations operation
      where operation.schedule_id=p_target_id and operation.generation=v_generation;
      if v_operation_state='reserved' then
        perform private.transition_publication_schedule_stream_operation_v1(
          v_operation_id,array['reserved'],'abandoned','cancelled_before_external'
        );
      end if;
      return v_result;
    end if;
    if v_state='reconcile_pending' and p_operation='retry' then
      raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
    end if;
    perform private.require_publication_reel_schedule_policy_v1();
    perform private.require_publication_reel_schedule_capacity_v1(v_actor,v_draft_id);
    if p_operation<>'schedule' then
      select schedule.generation into strict v_generation
      from private.publication_schedules schedule
      where schedule.id=p_target_id and schedule.owner_id=v_actor for update;
    end if;
    perform private.require_publication_reel_source_v1(
      v_actor,v_draft_id,
      case when p_operation='schedule' then null else p_target_id end,
      case when p_operation='schedule' then null else v_generation end
    );
    if p_operation<>'schedule' then
      select operation.operation_id into v_operation_id
      from private.publication_schedule_stream_operations operation
      where operation.schedule_id=p_target_id and operation.generation=v_generation;
      if found then
        select operation.state into v_operation_state
        from private.lock_publication_schedule_stream_operation_v1(v_operation_id) operation;
      end if;
      if v_operation_state in (
        'external_pending','outcome_unknown','reconcile_pending','external_observed'
      ) then
        raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
      end if;
    end if;
    v_result:=private.execute_publication_schedule_command_b2_core_v1(
      p_operation,p_target_id,p_expected_revision,p_client_command_id,
      p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
    );
    if p_operation='reschedule' and v_operation_state='reserved' then
      perform private.transition_publication_schedule_stream_operation_v1(
        v_operation_id,array['reserved'],'abandoned','rescheduled_before_external'
      );
    end if;
    return v_result;
  end if;
  return private.execute_publication_schedule_command_b2_core_v1(
    p_operation,p_target_id,p_expected_revision,p_client_command_id,
    p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
  );
end;
$function$;

revoke all on function private.execute_publication_schedule_command_b2_core_v1(
  text,uuid,bigint,uuid,timestamp,text,integer
) from public,anon,authenticated,service_role;
revoke all on function private.execute_publication_schedule_command_v1(
  text,uuid,bigint,uuid,timestamp,text,integer
) from public,anon,authenticated,service_role;

-- The private transition helper is callable only by the SQL owner. Public
-- service wrappers independently authenticate and fence their inputs.
create function private.lock_publication_schedule_stream_operation_v1(
  p_operation_id uuid
) returns private.publication_schedule_stream_operations
language plpgsql security invoker set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_schedule private.publication_schedules;
  v_schedule_id uuid;
  v_draft_id uuid;
  v_source_asset_id uuid;
begin
  select operation.schedule_id,operation.source_asset_id
    into v_schedule_id,v_source_asset_id
  from private.publication_schedule_stream_operations operation
  where operation.operation_id=p_operation_id;
  if not found then
    raise exception using errcode='42501',message='publication_schedule_stream_operation_not_found';
  end if;
  select schedule.draft_id into strict v_draft_id
  from private.publication_schedules schedule where schedule.id=v_schedule_id;
  perform private.lock_publication_draft_v1(v_draft_id);
  select schedule.* into strict v_schedule
  from private.publication_schedules schedule
  where schedule.id=v_schedule_id for update;
  perform draft.id from private.publication_drafts draft
  where draft.id=v_draft_id for update;
  perform asset.id from public.video_assets asset
  where asset.id=v_source_asset_id for update;
  select operation.* into strict v_operation
  from private.publication_schedule_stream_operations operation
  where operation.operation_id=p_operation_id
    and operation.schedule_id=v_schedule.id for update;
  return v_operation;
end;
$function$;

create function private.record_publication_schedule_stream_event_v1(
  p_operation private.publication_schedule_stream_operations,
  p_event text,
  p_error_code text default null
) returns void
language plpgsql security invoker set search_path='' as $function$
declare v_key text;
begin
  v_key:=p_operation.operation_id::text||':'||p_operation.state||':'||p_event||':'||
    coalesce(p_error_code,'')||':'||coalesce(p_operation.observed_require_signed_urls::text,'')||':'||
    p_operation.reconciliation_attempt_count::text;
  insert into private.publication_schedule_stream_events(
    operation_id,schedule_id,generation,state,event,error_code,
    observed_require_signed_urls,dedupe_key
  ) values (
    p_operation.operation_id,p_operation.schedule_id,p_operation.generation,
    p_operation.state,p_event,p_error_code,
    p_operation.observed_require_signed_urls,v_key
  ) on conflict(dedupe_key) do nothing;
end;
$function$;

create function private.require_publication_stream_operation_claim_v1(
  p_schedule_id uuid,
  p_generation bigint,
  p_claim_token uuid
) returns private.publication_schedule_stream_operations
language plpgsql security invoker set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_schedule private.publication_schedules;
  v_hash text;
begin
  v_hash:=pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    p_claim_token::text,'UTF8'
  ),'sha256'),'hex');
  select operation.operation_id into v_operation.operation_id
  from private.publication_schedule_stream_operations operation
  where operation.schedule_id=p_schedule_id and operation.generation=p_generation;
  if found then
    v_operation:=private.lock_publication_schedule_stream_operation_v1(v_operation.operation_id);
  end if;
  if found then
    select schedule.* into strict v_schedule
    from private.publication_schedules schedule
    where schedule.id=v_operation.schedule_id;
  end if;
  if not found or p_claim_token is null or v_operation.claim_token_hash<>v_hash
     or v_schedule.generation<>p_generation
     or (v_schedule.claim_token is not null
       and v_schedule.claim_token is distinct from p_claim_token) then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  return v_operation;
end;
$function$;

create function private.transition_publication_schedule_stream_operation_v1(
  p_operation_id uuid,
  p_expected_states text[],
  p_next_state text,
  p_error_code text default null,
  p_observed_require_signed_urls boolean default null
) returns jsonb
language plpgsql security invoker set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_schedule private.publication_schedules;
  v_replayed boolean;
begin
  v_operation:=private.lock_publication_schedule_stream_operation_v1(p_operation_id);
  select schedule.* into strict v_schedule from private.publication_schedules schedule
  where schedule.id=v_operation.schedule_id;
  v_replayed:=v_operation.state=p_next_state;
  if not (v_operation.state=any(p_expected_states) or v_replayed)
     or not (
       (v_operation.state='reserved' and p_next_state='external_pending')
       or (v_operation.state='reserved' and p_next_state='abandoned')
       or (v_operation.state='external_pending' and p_next_state in ('outcome_unknown','reconcile_pending','external_observed'))
       or (v_operation.state='outcome_unknown' and p_next_state in ('reconcile_pending','external_observed'))
       or (v_operation.state='reconcile_pending' and p_next_state='external_observed')
       or v_replayed
     ) then
    raise exception using errcode='40001',message='publication_schedule_stream_transition_invalid';
  end if;
  update private.publication_schedule_stream_operations operation set
    state=p_next_state,
    observed_require_signed_urls=coalesce(p_observed_require_signed_urls,operation.observed_require_signed_urls),
    observed_at=case when p_observed_require_signed_urls is null then operation.observed_at else pg_catalog.clock_timestamp() end,
    last_error_code=coalesce(p_error_code,operation.last_error_code),
    updated_at=pg_catalog.clock_timestamp()
  where operation.operation_id=p_operation_id
  returning operation.* into v_operation;
  perform private.record_publication_schedule_stream_event_v1(
    v_operation,p_next_state,p_error_code
  );
  if p_next_state in ('outcome_unknown','reconcile_pending','external_observed')
     and v_schedule.generation=v_operation.generation
     and v_schedule.state not in ('published','cancelled','terminal_failed','reconcile_pending') then
    update private.publication_schedules schedule set
      state='reconcile_pending',retryable=false,
      last_error_code=case when p_next_state='external_observed'
        then 'publication_boundary_not_proven' else 'provider_outcome_unknown' end,
      claim_token=null,claim_expires_at=null,revision=schedule.revision+1,
      updated_at=pg_catalog.clock_timestamp()
    where schedule.id=v_schedule.id;
  end if;
  return pg_catalog.jsonb_build_object(
    'operation_id',v_operation.operation_id,'state',v_operation.state,
    'schedule_id',v_operation.schedule_id,'generation',v_operation.generation,
    'replayed',v_replayed
  );
end;
$function$;

-- Preserve the B2 image implementation behind one typed dispatcher.
alter function public.prepare_publication_schedule_v1(uuid,bigint,uuid)
  rename to prepare_publication_schedule_b2_core_v1;
revoke all on function public.prepare_publication_schedule_b2_core_v1(uuid,bigint,uuid)
  from public,anon,authenticated,service_role;

create function public.prepare_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_schedule private.publication_schedules;
  v_kind text;
  v_source jsonb;
  v_operation private.publication_schedule_stream_operations;
  v_operation_id uuid;
  v_hash text;
begin
  perform private.require_publication_service_v1();
  select draft.kind into v_kind
  from private.publication_schedules schedule
  join private.publication_drafts draft on draft.id=schedule.draft_id
  where schedule.id=p_schedule_id;
  if v_kind is distinct from 'reel' then
    return public.prepare_publication_schedule_b2_core_v1(
      p_schedule_id,p_generation,p_claim_token
    );
  end if;
  v_schedule:=private.require_publication_claim_v1(
    p_schedule_id,p_generation,p_claim_token
  );
  perform private.require_publication_reel_schedule_policy_v1();
  v_source:=private.require_publication_reel_source_v1(
    v_schedule.owner_id,v_schedule.draft_id,p_schedule_id,p_generation
  );
  v_operation_id:=pg_catalog.md5(
    'publication-stream-operation-v1:'||p_schedule_id::text||':'||
    p_generation::text||':'||(v_source->>'asset_id')
  )::uuid;
  v_hash:=pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    p_claim_token::text,'UTF8'
  ),'sha256'),'hex');
  insert into private.publication_schedule_stream_operations(
    operation_id,schedule_id,generation,source_asset_id,source_generation,
    source_fingerprint,desired_require_signed_urls,state,claim_token_hash
  ) values (
    v_operation_id,p_schedule_id,p_generation,(v_source->>'asset_id')::uuid,
    (v_source->>'source_generation')::integer,v_source->>'source_fingerprint',
    false,'reserved',v_hash
  ) on conflict(schedule_id,generation) do nothing;
  select operation.* into strict v_operation
  from private.publication_schedule_stream_operations operation
  where operation.schedule_id=p_schedule_id and operation.generation=p_generation
  for update;
  if v_operation.source_asset_id<>(v_source->>'asset_id')::uuid
     or v_operation.source_generation<>(v_source->>'source_generation')::integer
     or v_operation.source_fingerprint<>(v_source->>'source_fingerprint') then
    raise exception using errcode='23505',message='publication_schedule_identity_conflict';
  end if;
  perform private.record_publication_schedule_stream_event_v1(v_operation,'reserved');
  return pg_catalog.jsonb_build_object(
    'schedule_id',p_schedule_id,'generation',p_generation,
    'claim_expires_at',v_schedule.claim_expires_at,
    'adapter_kind','stream_reel_visibility_v1',
    'operation_id',v_operation.operation_id,
    'operation_state',v_operation.state,
    'provider_reference',v_source->>'provider_reference',
    'desired_require_signed_urls',false
  );
end;
$function$;

create function public.begin_publication_schedule_stream_operation_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_schedule private.publication_schedules;
  v_operation private.publication_schedule_stream_operations;
  v_source jsonb;
  v_hash text;
  v_transition jsonb;
begin
  perform private.require_publication_service_v1();
  v_schedule:=private.require_publication_claim_v1(
    p_schedule_id,p_generation,p_claim_token
  );
  perform private.require_publication_reel_schedule_policy_v1();
  v_source:=private.require_publication_reel_source_v1(
    v_schedule.owner_id,v_schedule.draft_id,p_schedule_id,p_generation
  );
  v_hash:=pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    p_claim_token::text,'UTF8'
  ),'sha256'),'hex');
  select operation.* into v_operation
  from private.publication_schedule_stream_operations operation
  where operation.schedule_id=p_schedule_id and operation.generation=p_generation
  for update;
  if not found then
    raise exception using errcode='42501',message='publication_schedule_stream_operation_not_found';
  end if;
  if v_operation.source_asset_id<>(v_source->>'asset_id')::uuid
     or v_operation.source_generation<>(v_source->>'source_generation')::integer
     or v_operation.source_fingerprint<>(v_source->>'source_fingerprint') then
    raise exception using errcode='23505',message='publication_schedule_identity_conflict';
  end if;
  if v_operation.state='reserved' then
    update private.publication_schedule_stream_operations
      set claim_token_hash=v_hash,updated_at=pg_catalog.clock_timestamp()
    where operation_id=v_operation.operation_id;
    v_transition:=private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,array['reserved'],'external_pending'
    );
    return v_transition||pg_catalog.jsonb_build_object('may_mutate',true);
  end if;
  return pg_catalog.jsonb_build_object(
    'operation_id',v_operation.operation_id,'state',v_operation.state,
    'schedule_id',v_operation.schedule_id,'generation',v_operation.generation,
    'may_mutate',false,'replayed',true
  );
end;
$function$;

create function public.mark_publication_schedule_stream_unknown_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
begin
  perform private.require_publication_service_v1();
  v_operation:=private.require_publication_stream_operation_claim_v1(
    p_schedule_id,p_generation,p_claim_token
  );
  if v_operation.state='external_pending' then
    perform private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,array['external_pending'],'outcome_unknown',
      'provider_outcome_unknown'
    );
  end if;
  return private.transition_publication_schedule_stream_operation_v1(
    v_operation.operation_id,array['outcome_unknown'],'reconcile_pending',
    'provider_outcome_unknown'
  );
end;
$function$;

create function public.observe_publication_schedule_stream_operation_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid,
  p_observed_provider_reference text,
  p_observed_require_signed_urls boolean
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_reference text;
begin
  perform private.require_publication_service_v1();
  v_operation:=private.require_publication_stream_operation_claim_v1(
    p_schedule_id,p_generation,p_claim_token
  );
  select asset.cloudflare_uid into v_reference from public.video_assets asset
  where asset.id=v_operation.source_asset_id;
  if p_observed_provider_reference is null
     or p_observed_provider_reference<>v_reference
     or p_observed_require_signed_urls is null then
    raise exception using errcode='23505',message='publication_schedule_provider_mismatch';
  end if;
  if p_observed_require_signed_urls=false then
    return private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,
      array['external_pending','outcome_unknown','reconcile_pending'],
      'external_observed','publication_boundary_not_proven',false
    );
  end if;
  if v_operation.state='external_pending' then
    perform private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,array['external_pending'],'outcome_unknown',
      'provider_outcome_unknown',true
    );
    v_operation:=private.require_publication_stream_operation_claim_v1(
      p_schedule_id,p_generation,p_claim_token
    );
  end if;
  return private.transition_publication_schedule_stream_operation_v1(
    v_operation.operation_id,
    array['outcome_unknown','reconcile_pending'],
    'reconcile_pending','provider_outcome_unknown',true
  );
end;
$function$;

-- Reconciliation claims authorize GET/readback only. They never authorize a
-- second mutation and remain available while new Reel publication is disabled.
create function public.claim_publication_schedule_stream_reconciliations_v1(
  p_limit integer default 10
) returns setof jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_policy private.publication_reel_schedule_policy;
  v_token uuid;
  v_reference text;
begin
  perform private.require_publication_service_v1();
  select policy.* into strict v_policy
  from private.publication_reel_schedule_policy policy where policy.singleton;
  for v_operation in
    select operation.operation_id
    from private.publication_schedule_stream_operations operation
    where operation.state in ('external_pending','outcome_unknown','reconcile_pending')
      and (operation.reconcile_expires_at is null
        or operation.reconcile_expires_at<=pg_catalog.clock_timestamp())
      and operation.reconciliation_attempt_count<v_policy.max_reconciliation_attempts
    order by operation.updated_at,operation.operation_id
    limit greatest(1,least(coalesce(p_limit,10),10))
  loop
    v_operation:=private.lock_publication_schedule_stream_operation_v1(
      v_operation.operation_id
    );
    if v_operation.state not in ('external_pending','outcome_unknown','reconcile_pending')
       or (v_operation.reconcile_expires_at is not null
         and v_operation.reconcile_expires_at>pg_catalog.clock_timestamp())
       or v_operation.reconciliation_attempt_count>=v_policy.max_reconciliation_attempts then
      continue;
    end if;
    v_token:=pg_catalog.gen_random_uuid();
    update private.publication_schedule_stream_operations operation set
      reconcile_token_hash=pg_catalog.encode(extensions.digest(
        pg_catalog.convert_to(v_token::text,'UTF8'),'sha256'
      ),'hex'),
      reconcile_expires_at=pg_catalog.clock_timestamp()+interval '2 minutes',
      reconciliation_attempt_count=operation.reconciliation_attempt_count+1,
      state='reconcile_pending',updated_at=pg_catalog.clock_timestamp()
    where operation.operation_id=v_operation.operation_id
    returning operation.* into v_operation;
    select asset.cloudflare_uid into v_reference from public.video_assets asset
    where asset.id=v_operation.source_asset_id;
    perform private.record_publication_schedule_stream_event_v1(
      v_operation,'reconcile_claimed'
    );
    return next pg_catalog.jsonb_build_object(
      'operation_id',v_operation.operation_id,'schedule_id',v_operation.schedule_id,
      'generation',v_operation.generation,'reconcile_token',v_token,
      'reconcile_expires_at',v_operation.reconcile_expires_at,
      'provider_reference',v_reference,
      'desired_require_signed_urls',v_operation.desired_require_signed_urls,
      'operation_state',v_operation.state
    );
  end loop;
end;
$function$;

create function public.reconcile_publication_schedule_stream_operation_v1(
  p_operation_id uuid,p_reconcile_token uuid,
  p_observed_provider_reference text,
  p_observed_require_signed_urls boolean
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_hash text;
  v_fingerprint text;
  v_reference text;
  v_result jsonb;
  v_receipt private.publication_schedule_stream_reconcile_receipts;
begin
  perform private.require_publication_service_v1();
  if p_reconcile_token is null then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  v_hash:=pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    p_reconcile_token::text,'UTF8'
  ),'sha256'),'hex');
  v_fingerprint:=pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      p_operation_id,p_observed_provider_reference,p_observed_require_signed_urls
    )::text,'UTF8'
  ),'sha256'),'hex');
  v_operation:=private.lock_publication_schedule_stream_operation_v1(p_operation_id);
  select receipt.* into v_receipt
  from private.publication_schedule_stream_reconcile_receipts receipt
  where receipt.operation_id=p_operation_id
    and receipt.reconcile_token_hash=v_hash;
  if found then
    if v_receipt.request_fingerprint<>v_fingerprint then
      raise exception using errcode='23505',message='publication_schedule_command_conflict';
    end if;
    return v_receipt.result;
  end if;
  if v_operation.reconcile_token_hash is distinct from v_hash
     or v_operation.reconcile_expires_at is null
     or v_operation.reconcile_expires_at<=pg_catalog.clock_timestamp() then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  select asset.cloudflare_uid into v_reference from public.video_assets asset
  where asset.id=v_operation.source_asset_id;
  if p_observed_provider_reference is null
     or p_observed_provider_reference<>v_reference
     or p_observed_require_signed_urls is null then
    raise exception using errcode='23505',message='publication_schedule_provider_mismatch';
  end if;
  if p_observed_require_signed_urls=false then
    v_result:=private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,
      array['external_pending','outcome_unknown','reconcile_pending'],
      'external_observed','publication_boundary_not_proven',false
    );
  else
    if v_operation.state='external_pending' then
      perform private.transition_publication_schedule_stream_operation_v1(
        v_operation.operation_id,array['external_pending'],'outcome_unknown',
        'provider_outcome_unknown',true
      );
      v_operation:=private.lock_publication_schedule_stream_operation_v1(
        p_operation_id
      );
    end if;
    v_result:=private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,array['outcome_unknown','reconcile_pending'],
      'reconcile_pending','provider_outcome_unknown',true
    );
  end if;
  update private.publication_schedule_stream_operations set
    reconcile_token_hash=null,reconcile_expires_at=null
  where operation_id=p_operation_id;
  insert into private.publication_schedule_stream_reconcile_receipts(
    operation_id,reconcile_token_hash,request_fingerprint,result
  ) values (
    p_operation_id,v_hash,v_fingerprint,v_result
  );
  return v_result;
end;
$function$;

-- Generic B2 failure/recovery remains the canonical image path. Reel work
-- that might have crossed the external boundary is diverted atomically into
-- observation-only reconciliation before either core can make it retryable.
alter function public.fail_publication_schedule_v1(uuid,bigint,uuid,text,boolean)
  rename to fail_publication_schedule_b2_core_v1;
revoke all on function public.fail_publication_schedule_b2_core_v1(
  uuid,bigint,uuid,text,boolean
) from public,anon,authenticated,service_role;

create function public.fail_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid,
  p_error_code text,p_retryable boolean
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_operation private.publication_schedule_stream_operations;
  v_operation_id uuid;
  v_schedule private.publication_schedules;
  v_result jsonb;
begin
  perform private.require_publication_service_v1();
  select operation.operation_id into v_operation_id
  from private.publication_schedule_stream_operations operation
  join private.publication_schedules schedule on schedule.id=operation.schedule_id
  join private.publication_drafts draft on draft.id=schedule.draft_id
  where operation.schedule_id=p_schedule_id
    and operation.generation=p_generation and draft.kind='reel';
  if found then
    v_operation:=private.lock_publication_schedule_stream_operation_v1(v_operation_id);
    if v_operation.state in (
      'external_pending','outcome_unknown','reconcile_pending','external_observed'
    ) then
      v_operation:=private.require_publication_stream_operation_claim_v1(
        p_schedule_id,p_generation,p_claim_token
      );
      perform private.transition_publication_schedule_stream_operation_v1(
        v_operation.operation_id,array[v_operation.state],
        case when v_operation.state in ('external_observed','reconcile_pending')
          then v_operation.state else 'reconcile_pending' end,
        case when v_operation.state='external_observed'
          then 'publication_boundary_not_proven' else 'provider_outcome_unknown' end
      );
      select schedule.* into strict v_schedule
      from private.publication_schedules schedule where schedule.id=p_schedule_id;
      return pg_catalog.jsonb_build_object(
        'schedule_id',v_schedule.id,'state',v_schedule.state,
        'retryable',false,'last_error_code',v_schedule.last_error_code,
        'next_attempt_at',v_schedule.next_attempt_at,
        'attempt_count',v_schedule.attempt_count
      );
    end if;
  end if;
  v_result:=public.fail_publication_schedule_b2_core_v1(
    p_schedule_id,p_generation,p_claim_token,p_error_code,p_retryable
  );
  if v_operation_id is not null then
    v_operation:=private.lock_publication_schedule_stream_operation_v1(v_operation_id);
    select schedule.* into strict v_schedule
    from private.publication_schedules schedule where schedule.id=p_schedule_id;
    if v_operation.state='reserved' and v_schedule.state='terminal_failed' then
      perform private.transition_publication_schedule_stream_operation_v1(
        v_operation.operation_id,array['reserved'],'abandoned',
        'terminal_before_external'
      );
    end if;
    -- retryable_failed deliberately retains reserved for the next same-
    -- generation claim; begin replaces its old claim hash atomically.
    if v_operation.state='reserved' and v_schedule.state='retryable_failed' then
      null;
    end if;
  end if;
  return v_result;
end;
$function$;

alter function public.reconcile_publication_schedules_v1(integer)
  rename to reconcile_publication_schedules_b2_core_v1;
revoke all on function public.reconcile_publication_schedules_b2_core_v1(integer)
  from public,anon,authenticated,service_role;

create function public.reconcile_publication_schedules_v1(
  p_limit integer default 10
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  v_limit integer:=greatest(1,least(coalesce(p_limit,10),10));
  v_operation private.publication_schedule_stream_operations;
  v_schedule private.publication_schedules;
  v_core jsonb;
  v_recovered integer:=0;
  v_handled integer:=0;
begin
  perform private.require_publication_service_v1();
  -- Only reservations whose schedule was already proven terminal/cancelled by
  -- an earlier bounded wake are abandoned. Active expired claims go through
  -- the B2 core below first, so a retryable result retains the reservation.
  for v_operation in
    select operation.operation_id
    from private.publication_schedule_stream_operations operation
    join private.publication_schedules schedule on schedule.id=operation.schedule_id
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where draft.kind='reel' and operation.state='reserved'
      and schedule.state in ('terminal_failed','cancelled')
    order by operation.updated_at,operation.operation_id
    limit greatest(0,v_limit-v_handled)
  loop
    v_operation:=private.lock_publication_schedule_stream_operation_v1(
      v_operation.operation_id
    );
    select schedule.* into strict v_schedule
    from private.publication_schedules schedule where schedule.id=v_operation.schedule_id;
    if v_operation.state='reserved'
       and v_schedule.state in ('terminal_failed','cancelled') then
      perform private.transition_publication_schedule_stream_operation_v1(
        v_operation.operation_id,array['reserved'],'abandoned',
        case when v_schedule.state='cancelled'
          then 'cancelled_before_external' else 'terminal_before_external' end
      );
      v_handled:=v_handled+1;
    end if;
  end loop;
  for v_operation in
    select operation.operation_id
    from private.publication_schedule_stream_operations operation
    join private.publication_schedules schedule on schedule.id=operation.schedule_id
    join private.publication_drafts draft on draft.id=schedule.draft_id
    where draft.kind='reel'
      and operation.state in (
        'external_pending','outcome_unknown','reconcile_pending','external_observed'
      )
      and schedule.state in ('claimed','materializing','publishing')
      and schedule.claim_expires_at<=pg_catalog.clock_timestamp()
    order by operation.updated_at,operation.operation_id
    limit greatest(0,v_limit-v_handled)
  loop
    v_operation:=private.lock_publication_schedule_stream_operation_v1(
      v_operation.operation_id
    );
    select schedule.* into strict v_schedule
    from private.publication_schedules schedule where schedule.id=v_operation.schedule_id;
    if v_schedule.state not in ('claimed','materializing','publishing')
       or v_schedule.claim_expires_at>pg_catalog.clock_timestamp()
       or v_operation.state not in (
         'external_pending','outcome_unknown','reconcile_pending','external_observed'
       ) then
      continue;
    end if;
    perform private.transition_publication_schedule_stream_operation_v1(
      v_operation.operation_id,array[v_operation.state],
      case when v_operation.state in ('external_observed','reconcile_pending')
        then v_operation.state else 'reconcile_pending' end,
      case when v_operation.state='external_observed'
        then 'publication_boundary_not_proven' else 'provider_outcome_unknown' end
    );
    v_recovered:=v_recovered+1;
    v_handled:=v_handled+1;
  end loop;
  if v_handled>=v_limit then
    return pg_catalog.jsonb_build_object('recovered',v_recovered,'released',0);
  end if;
  v_core:=public.reconcile_publication_schedules_b2_core_v1(v_limit-v_handled);
  return pg_catalog.jsonb_build_object(
    'recovered',v_recovered+coalesce((v_core->>'recovered')::integer,0),
    'released',coalesce((v_core->>'released')::integer,0)
  );
end;
$function$;

-- A Reel schedule can never cross the publication boundary in C2. The B2
-- image publication core remains available only behind this dispatcher.
alter function public.publish_publication_schedule_v1(uuid,bigint,uuid)
  rename to publish_publication_schedule_b2_core_v1;
revoke all on function public.publish_publication_schedule_b2_core_v1(uuid,bigint,uuid)
  from public,anon,authenticated,service_role;

create function public.publish_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare v_kind text;
begin
  perform private.require_publication_service_v1();
  select draft.kind into v_kind
  from private.publication_schedules schedule
  join private.publication_drafts draft on draft.id=schedule.draft_id
  where schedule.id=p_schedule_id;
  if v_kind='reel' then
    raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
  end if;
  return public.publish_publication_schedule_b2_core_v1(
    p_schedule_id,p_generation,p_claim_token
  );
end;
$function$;

revoke all on function private.require_publication_reel_schedule_policy_v1(),
  private.publication_reel_source_fingerprint_v1(uuid,public.video_assets),
  private.require_publication_reel_source_v1(uuid,uuid,uuid,bigint),
  private.lock_publication_reel_schedule_owner_v1(uuid),
  private.require_publication_reel_schedule_capacity_v1(uuid,uuid),
  private.publication_schedule_command_replay_v1(
    text,uuid,bigint,uuid,timestamp without time zone,text,integer
  ),
  private.guard_publication_draft_video_operation_retention_v1(),
  private.lock_publication_schedule_stream_operation_v1(uuid),
  private.record_publication_schedule_stream_event_v1(
    private.publication_schedule_stream_operations,text,text
  ),
  private.require_publication_stream_operation_claim_v1(uuid,bigint,uuid),
  private.transition_publication_schedule_stream_operation_v1(
    uuid,text[],text,text,boolean
  ) from public,anon,authenticated,service_role;

revoke all on function public.prepare_publication_schedule_v1(uuid,bigint,uuid),
  public.begin_publication_schedule_stream_operation_v1(uuid,bigint,uuid),
  public.mark_publication_schedule_stream_unknown_v1(uuid,bigint,uuid),
  public.observe_publication_schedule_stream_operation_v1(uuid,bigint,uuid,text,boolean),
  public.claim_publication_schedule_stream_reconciliations_v1(integer),
  public.reconcile_publication_schedule_stream_operation_v1(uuid,uuid,text,boolean),
  public.fail_publication_schedule_v1(uuid,bigint,uuid,text,boolean),
  public.reconcile_publication_schedules_v1(integer),
  public.publish_publication_schedule_v1(uuid,bigint,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.prepare_publication_schedule_v1(uuid,bigint,uuid),
  public.begin_publication_schedule_stream_operation_v1(uuid,bigint,uuid),
  public.mark_publication_schedule_stream_unknown_v1(uuid,bigint,uuid),
  public.observe_publication_schedule_stream_operation_v1(uuid,bigint,uuid,text,boolean),
  public.claim_publication_schedule_stream_reconciliations_v1(integer),
  public.reconcile_publication_schedule_stream_operation_v1(uuid,uuid,text,boolean),
  public.fail_publication_schedule_v1(uuid,bigint,uuid,text,boolean),
  public.reconcile_publication_schedules_v1(integer),
  public.publish_publication_schedule_v1(uuid,bigint,uuid)
  to service_role;

-- Reassert C1/B2 private helper ACLs after replacement.
revoke all on function private.lock_publication_draft_v1(uuid),
  private.guard_publication_schedule_draft_kind_c1()
  from public,anon,authenticated,service_role;

commit;
