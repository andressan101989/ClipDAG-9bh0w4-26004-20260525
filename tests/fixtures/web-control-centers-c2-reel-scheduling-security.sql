create schema extensions;
create extension pgcrypto with schema extensions;
create schema auth;
create schema private;

create role anon noinherit;
create role authenticated noinherit;
create role service_role noinherit;
grant usage on schema public,auth to anon,authenticated,service_role;
grant usage on schema private to authenticated,service_role;

create function auth.uid() returns uuid language sql stable set search_path=''
as $$select nullif(pg_catalog.current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function auth.role() returns text language sql stable set search_path=''
as $$select nullif(pg_catalog.current_setting('request.jwt.claim.role',true),'')$$;

create table auth.users(id uuid primary key);

create table private.publication_drafts(
  id uuid primary key default pg_catalog.gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  kind text not null check(kind in('photo','carousel','reel')),
  state text not null default 'draft' check(state in('draft','published','deleted')),
  revision bigint not null default 1 check(revision>0),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create table private.publication_schedules(
  id uuid primary key default pg_catalog.gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  draft_id uuid not null references private.publication_drafts(id),
  draft_revision bigint not null check(draft_revision>0),
  publish_command_id uuid not null,
  request_fingerprint text not null check(request_fingerprint ~ '^[0-9a-f]{64}$'),
  state text not null default 'scheduled'
    constraint publication_schedules_state_check check(state in(
      'scheduled','claimed','materializing','publishing','published',
      'retryable_failed','terminal_failed','cancelled'
    )),
  revision bigint not null default 1 check(revision>0),
  generation bigint not null default 1 check(generation>0),
  scheduled_for timestamptz not null,
  timezone_name text not null default 'UTC',
  local_scheduled_at timestamp not null,
  utc_offset_minutes integer,
  attempt_count integer not null default 0 check(attempt_count>=0 and attempt_count<=max_attempts),
  max_attempts integer not null default 5 check(max_attempts between 1 and 5),
  next_attempt_at timestamptz not null,
  claim_token uuid,
  claim_expires_at timestamptz,
  retryable boolean not null default false,
  last_error_code text,
  post_id uuid,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique(owner_id,publish_command_id)
);
create unique index publication_schedules_active_draft_idx
  on private.publication_schedules(draft_id)
  where state in('scheduled','claimed','materializing','publishing','retryable_failed');
create table private.publication_schedule_commands(
  owner_id uuid not null references auth.users(id),
  command_id uuid not null,
  schedule_id uuid references private.publication_schedules(id),
  operation text not null,
  fingerprint text not null,
  result jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key(owner_id,command_id)
);

create table public.video_assets(
  id uuid primary key,
  owner_id uuid not null references auth.users(id),
  provider text not null default 'cloudflare_stream',
  purpose text not null,
  visibility text not null,
  status text not null,
  cloudflare_uid text unique,
  mime_type text not null,
  size_bytes bigint not null,
  max_duration_seconds integer not null,
  duration_seconds numeric,
  hls_url text,
  dash_url text,
  thumbnail_url text,
  provider_metadata jsonb not null default '{}'::jsonb,
  ready_at timestamptz,
  lifecycle_contract_version integer not null default 1,
  publication_draft_generation integer,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);
create table public.video_asset_links(
  id uuid primary key default pg_catalog.gen_random_uuid(),
  asset_id uuid not null references public.video_assets(id) on delete cascade,
  owner_id uuid not null references auth.users(id),
  entity_type text not null,
  entity_id uuid not null,
  slot text not null,
  position integer not null,
  unique(entity_type,entity_id,slot,position)
);

alter table private.publication_drafts enable row level security;
alter table private.publication_drafts force row level security;
alter table private.publication_schedules enable row level security;
alter table private.publication_schedules force row level security;
alter table private.publication_schedule_commands enable row level security;
alter table private.publication_schedule_commands force row level security;
alter table public.video_assets enable row level security;
alter table public.video_assets force row level security;
alter table public.video_asset_links enable row level security;
alter table public.video_asset_links force row level security;
revoke all on private.publication_drafts,private.publication_schedules,
  private.publication_schedule_commands,
  public.video_assets,public.video_asset_links from public,anon,authenticated,service_role;

create function private.guard_publication_schedule_audit_v1()
returns trigger language plpgsql security invoker set search_path=''
as $$begin raise exception using errcode='55000',message='publication_schedule_audit_immutable';end$$;

create function private.lock_publication_draft_v1(p_draft_id uuid)
returns void language plpgsql security invoker set search_path=''
as $$begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-draft-gate:'||p_draft_id::text,0
  ));
end$$;

create function private.guard_publication_schedule_draft_kind_c1()
returns trigger language plpgsql security definer set search_path=''
as $$declare v_kind text;begin
  select kind into v_kind from private.publication_drafts where id=new.draft_id;
  if v_kind not in('photo','carousel') then
    raise exception using errcode='23514',message='publication_asset_set_invalid';
  end if;
  return new;
end$$;
create trigger publication_schedules_guard_draft_kind_c1
before insert on private.publication_schedules for each row
execute function private.guard_publication_schedule_draft_kind_c1();

create function private.execute_publication_schedule_command_v1(
  p_operation text,p_target_id uuid,p_expected_revision bigint,
  p_client_command_id uuid,p_local_scheduled_at timestamp,
  p_timezone_name text,p_utc_offset_minutes integer
) returns jsonb language plpgsql security invoker set search_path=''
as $$declare
  v_actor uuid:=auth.uid();
  v_draft private.publication_drafts;
  v_schedule private.publication_schedules;
begin
  if v_actor is null then raise exception using errcode='42501',message='publication_auth_required';end if;
  if p_operation='schedule' then
    select * into v_draft from private.publication_drafts
    where id=p_target_id and owner_id=v_actor;
    if not found then raise exception using errcode='42501',message='publication_draft_not_found';end if;
    insert into private.publication_schedules(
      owner_id,draft_id,draft_revision,publish_command_id,request_fingerprint,
      scheduled_for,timezone_name,local_scheduled_at,utc_offset_minutes,next_attempt_at
    ) values(
      v_actor,v_draft.id,v_draft.revision,p_client_command_id,repeat('a',64),
      pg_catalog.clock_timestamp()+interval '1 day','UTC',
      pg_catalog.clock_timestamp() at time zone 'UTC',0,
      pg_catalog.clock_timestamp()+interval '1 day'
    ) returning * into v_schedule;
  elsif p_operation='cancel' then
    update private.publication_schedules set
      state='cancelled',generation=generation+1,revision=revision+1,
      claim_token=null,claim_expires_at=null,retryable=false,last_error_code=null
    where id=p_target_id and owner_id=v_actor returning * into v_schedule;
    if not found then raise exception using errcode='42501',message='publication_schedule_not_found';end if;
  else
    raise exception using errcode='55000',message='fixture_operation_unsupported';
  end if;
  return pg_catalog.jsonb_build_object(
    'id',v_schedule.id,'draft_id',v_schedule.draft_id,
    'state',v_schedule.state,'generation',v_schedule.generation,
    'kind','b2_core'
  );
end$$;

create function public.schedule_my_publication_draft_v1(
  p_draft_id uuid,p_expected_revision bigint,p_client_command_id uuid,
  p_local_scheduled_at timestamp,p_timezone_name text,p_utc_offset_minutes integer default null
) returns jsonb language plpgsql security definer set search_path=''
as $$begin return private.execute_publication_schedule_command_v1(
  'schedule',p_draft_id,p_expected_revision,p_client_command_id,
  p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes
);end$$;
create function public.cancel_my_publication_schedule_v1(
  p_schedule_id uuid,p_expected_revision bigint,p_client_command_id uuid
) returns jsonb language plpgsql security definer set search_path=''
as $$begin return private.execute_publication_schedule_command_v1(
  'cancel',p_schedule_id,p_expected_revision,p_client_command_id,null,null,null
);end$$;

create function private.require_publication_service_v1()
returns void language plpgsql security invoker set search_path=''
as $$begin
  if coalesce(pg_catalog.current_setting('role',true),'')<>'service_role'
    and not(session_user='service_role' and pg_catalog.current_setting('role',true)='none') then
    raise exception using errcode='42501',message='publication_service_required';
  end if;
end$$;

create function private.require_publication_claim_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid,
  p_lock_draft boolean default true,p_validate_draft boolean default true
) returns private.publication_schedules
language plpgsql security invoker set search_path=''
as $$declare v_schedule private.publication_schedules;begin
  select * into v_schedule from private.publication_schedules
  where id=p_schedule_id for update;
  if not found or v_schedule.generation<>p_generation
    or v_schedule.claim_token is distinct from p_claim_token
    or v_schedule.state not in('claimed','materializing','publishing')
    or v_schedule.claim_expires_at<=pg_catalog.clock_timestamp() then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  return v_schedule;
end$$;

create function public.prepare_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb language plpgsql security definer set search_path=''
as $$begin
  perform private.require_publication_service_v1();
  perform private.require_publication_claim_v1(p_schedule_id,p_generation,p_claim_token);
  return pg_catalog.jsonb_build_object(
    'schedule_id',p_schedule_id,'generation',p_generation,
    'claim_expires_at',pg_catalog.clock_timestamp()+interval '1 minute',
    'items',pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('fixture',true))
  );
end$$;

create function public.publish_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb language plpgsql security definer set search_path=''
as $$begin
  perform private.require_publication_service_v1();
  return pg_catalog.jsonb_build_object(
    'schedule_id',p_schedule_id,'generation',p_generation,
    'state','published','post_id',pg_catalog.gen_random_uuid()
  );
end$$;

create function public.fail_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid,
  p_error_code text,p_retryable boolean
) returns jsonb language plpgsql security definer set search_path=''
as $$begin
  perform private.require_publication_service_v1();
  return pg_catalog.jsonb_build_object(
    'schedule_id',p_schedule_id,
    'state',case when p_retryable then 'retryable_failed' else 'terminal_failed' end,
    'retryable',p_retryable,'last_error_code',p_error_code,
    'next_attempt_at',pg_catalog.clock_timestamp(),'attempt_count',1
  );
end$$;

create function public.reconcile_publication_schedules_v1(p_limit integer default 10)
returns jsonb language plpgsql security definer set search_path=''
as $$begin
  perform private.require_publication_service_v1();
  return pg_catalog.jsonb_build_object('recovered',0,'released',0);
end$$;

revoke all on function private.guard_publication_schedule_audit_v1(),
  private.lock_publication_draft_v1(uuid),
  private.guard_publication_schedule_draft_kind_c1(),
  private.execute_publication_schedule_command_v1(text,uuid,bigint,uuid,timestamp,text,integer),
  private.require_publication_service_v1(),
  private.require_publication_claim_v1(uuid,bigint,uuid,boolean,boolean)
  from public,anon,authenticated,service_role;
revoke all on function public.schedule_my_publication_draft_v1(uuid,bigint,uuid,timestamp,text,integer),
  public.cancel_my_publication_schedule_v1(uuid,bigint,uuid),
  public.prepare_publication_schedule_v1(uuid,bigint,uuid),
  public.publish_publication_schedule_v1(uuid,bigint,uuid),
  public.fail_publication_schedule_v1(uuid,bigint,uuid,text,boolean),
  public.reconcile_publication_schedules_v1(integer)
  from public,anon,authenticated,service_role;
grant execute on function public.schedule_my_publication_draft_v1(uuid,bigint,uuid,timestamp,text,integer),
  public.cancel_my_publication_schedule_v1(uuid,bigint,uuid) to authenticated;
grant execute on function public.prepare_publication_schedule_v1(uuid,bigint,uuid),
  public.publish_publication_schedule_v1(uuid,bigint,uuid),
  public.fail_publication_schedule_v1(uuid,bigint,uuid,text,boolean),
  public.reconcile_publication_schedules_v1(integer) to service_role;
