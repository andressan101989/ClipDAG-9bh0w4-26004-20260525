begin;

-- Candidate signed-only Reel boundary. The C2 activation checks stay fixed OFF.
-- No Stream visibility mutation, provider credentials, or signed URLs are persisted.
-- Recovering a successful exact fence remains possible even after the lease expires.
do $guard$ begin
  if exists(select 1 from private.publication_schedule_stream_operations where state<>'abandoned') then
    raise exception using errcode='55000',message='publication_reel_legacy_operation_unresolved';
  end if;
end; $guard$;

alter table private.publication_reel_schedule_policy
  drop constraint publication_reel_schedule_policy_capability_check;
update private.publication_reel_schedule_policy set capability='signed_post_authorization_v1',
  reviewed_at=pg_catalog.clock_timestamp() where singleton;
alter table private.publication_reel_schedule_policy
  alter column capability set default 'signed_post_authorization_v1',
  add constraint publication_reel_schedule_policy_capability_check check(capability='signed_post_authorization_v1');

-- Enabling requires the existing fixed activation checks to be deliberately replaced
-- by a future reviewed migration. Test fixtures alone may simulate that transition.
create or replace function private.require_publication_reel_schedule_policy_v1()
returns private.publication_reel_schedule_policy
language plpgsql stable security invoker set search_path='' as $function$
declare v_policy private.publication_reel_schedule_policy;
begin
  select * into v_policy from private.publication_reel_schedule_policy where singleton;
  if not found or v_policy.activation_state<>'proven' or not v_policy.publication_boundary_enabled
    or v_policy.capability<>'signed_post_authorization_v1' or v_policy.adapter_version<>1
    or v_policy.evidence_digest=pg_catalog.repeat('0',64) then
    raise exception using errcode='55000',message='publication_reel_schedule_not_proven';
  end if;
  return v_policy;
end;
$function$;

-- The old C2 provider promotion contract remains historical, never executable
-- by the production service role. All future Reel work is a SQL-only commit.
revoke all on function public.begin_publication_schedule_stream_operation_v1(uuid,bigint,uuid),
  public.mark_publication_schedule_stream_unknown_v1(uuid,bigint,uuid),
  public.observe_publication_schedule_stream_operation_v1(uuid,bigint,uuid,text,boolean),
  public.claim_publication_schedule_stream_reconciliations_v1(integer),
  public.reconcile_publication_schedule_stream_operation_v1(uuid,uuid,text,boolean)
  from public,anon,authenticated,service_role;

-- Same canonical schedule, same receipt. Freeze the actual signed source at admission.
alter table private.publication_schedules
  add column signed_reel_source_asset_id uuid references public.video_assets(id) on delete restrict,
  add column signed_reel_source_generation integer,
  add column signed_reel_source_fingerprint text,
  add constraint publication_schedules_signed_reel_source_check check(
    (signed_reel_source_asset_id is null and signed_reel_source_generation is null and signed_reel_source_fingerprint is null)
    or (signed_reel_source_asset_id is not null and signed_reel_source_generation is not null
      and signed_reel_source_generation>=1 and signed_reel_source_fingerprint is not null
      and signed_reel_source_fingerprint~'^[0-9a-f]{64}$')
  );
alter table private.publication_receipts drop constraint publication_receipts_kind_check,
  add constraint publication_receipts_kind_check check(kind in ('photo','carousel')
    or (kind='reel' and operation='draft' and pg_catalog.cardinality(ordered_asset_ids)=1));
alter table private.publication_drafts drop constraint publication_drafts_reel_state_check;

-- Old clients can consume the anonymous resolver only for a public owner.
-- Reject private profiles at both admission and commit until authenticated playback is deployed.
create function private.require_signed_reel_public_owner_v1(p_actor uuid)
returns void language plpgsql security invoker set search_path='' as $function$
declare v_private boolean;
begin
  select profile.is_private into v_private from public.user_profiles profile where profile.id=p_actor for share;
  if not found or v_private is distinct from false then
    raise exception using errcode='42501',message='content_blocked';
  end if;
end;
$function$;
create function private.require_signed_reel_frozen_source_v1(
  p_schedule private.publication_schedules,p_source jsonb
) returns void language plpgsql security invoker set search_path='' as $function$
begin
  if p_schedule.signed_reel_source_asset_id is distinct from (p_source->>'asset_id')::uuid
    or p_schedule.signed_reel_source_generation is distinct from (p_source->>'source_generation')::integer
    or p_schedule.signed_reel_source_fingerprint is distinct from p_source->>'source_fingerprint' then
    raise exception using errcode='23505',message='publication_schedule_identity_conflict';
  end if;
end;
$function$;

-- Preserve the existing image command core; add just the signed Reel source
-- branch and nullable source snapshot to its canonical insert.
create or replace function private.execute_publication_schedule_command_b2_core_v1(
  p_operation text, p_target_id uuid, p_expected_revision bigint,
  p_client_command_id uuid, p_local_scheduled_at timestamp,
  p_timezone_name text, p_utc_offset_minutes integer
) returns jsonb language plpgsql security invoker set search_path = '' as $function$
declare
  v_actor uuid := auth.uid();
  v_schedule private.publication_schedules;
  v_draft private.publication_drafts;
  v_command private.publication_schedule_commands;
  v_policy private.publication_schedule_policy;
  v_fingerprint text;
  v_instant timestamptz;
  v_now timestamptz;
  v_assets uuid[];
  v_reel_source jsonb;
  v_result jsonb;
  v_gate_draft uuid;
begin
  if v_actor is null then
    raise exception using errcode='42501', message='publication_auth_required';
  end if;
  if p_operation is null or p_operation not in ('schedule','reschedule','cancel','retry')
     or p_target_id is null or p_client_command_id is null
     or p_expected_revision is null or p_expected_revision < 1 then
    raise exception using errcode='22023', message='publication_schedule_input_invalid';
  end if;
  if p_operation='schedule' then v_gate_draft:=p_target_id;
  else select draft_id into v_gate_draft from private.publication_schedules where id=p_target_id and owner_id=v_actor; end if;
  perform private.lock_publication_draft_v1(v_gate_draft);
  v_fingerprint := pg_catalog.encode(extensions.digest(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object('operation',p_operation,'target_id',p_target_id,
      'expected_revision',p_expected_revision,
      'local_scheduled_at',pg_catalog.to_char(p_local_scheduled_at,'YYYY-MM-DD"T"HH24:MI:SS.US'),
      'timezone_name',p_timezone_name,'utc_offset_minutes',p_utc_offset_minutes)::text,
    'UTF8'),'sha256'),'hex');
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-schedule-command:'||v_actor::text||':'||p_client_command_id::text,0));
  select command.* into v_command from private.publication_schedule_commands command
    where command.owner_id=v_actor and command.command_id=p_client_command_id;
  if found then
    if v_command.operation<>p_operation or v_command.fingerprint<>v_fingerprint then
      raise exception using errcode='23505', message='publication_schedule_command_conflict';
    end if;
    return v_command.result;
  end if;

  if p_operation <> 'schedule' then
    select schedule.* into v_schedule from private.publication_schedules schedule
      where schedule.id=p_target_id and schedule.owner_id=v_actor for update;
    if not found then
      raise exception using errcode='42501', message='publication_schedule_not_found';
    end if;
    if v_schedule.revision<>p_expected_revision
       or v_schedule.state in ('published','cancelled')
       or (v_schedule.state='terminal_failed' and p_operation<>'cancel') then
      raise exception using errcode='40001', message='publication_schedule_conflict';
    end if;
  end if;
  select draft.* into v_draft from private.publication_drafts draft
    where draft.id=case when p_operation='schedule' then p_target_id else v_schedule.draft_id end
      and draft.owner_id=v_actor for update;
  if not found then
    raise exception using errcode='42501', message='publication_draft_not_found';
  end if;
  -- Cancellation remains possible after edits/deletion/source loss. It needs
  -- no ready media, but cannot cancel a draft whose publication already won.
  if p_operation='cancel' then
    if v_draft.state='published' then
      raise exception using errcode='40001', message='publication_schedule_conflict';
    end if;
  else
    if v_draft.state<>'draft' or v_draft.revision<>
      (case when p_operation='schedule' then p_expected_revision else v_schedule.draft_revision end) then
      raise exception using errcode='40001', message='publication_draft_conflict';
    end if;
    if p_operation='schedule' and exists(select 1 from private.publication_schedules schedule
      where schedule.draft_id=v_draft.id and schedule.state in
        ('scheduled','claimed','materializing','publishing','retryable_failed')) then
      raise exception using errcode='23505', message='publication_schedule_exists';
    end if;
    select pg_catalog.array_agg(link.asset_id order by link.position) into v_assets
      from public.media_asset_links link where link.entity_type='publication_draft'
        and link.entity_id=v_draft.id and link.slot='media';
    if v_draft.kind='reel' then
      perform private.require_publication_reel_schedule_policy_v1();
      perform private.require_signed_reel_public_owner_v1(v_actor);
      if nullif(pg_catalog.btrim(v_draft.caption),'') is null then
        raise exception using errcode='22023',message='publication_schedule_input_invalid';
      end if;
      v_reel_source:=private.require_publication_reel_source_v1(v_actor,v_draft.id,
        case when p_operation='schedule' then null else v_schedule.id end,
        case when p_operation='schedule' then null else v_schedule.generation end);
      if p_operation<>'schedule' then
        perform private.require_signed_reel_frozen_source_v1(v_schedule,v_reel_source);
      end if;
    else
    perform private.require_publication_asset_set_v1(v_actor,v_draft.kind,v_assets,'private');
    end if;
  end if;

  select policy.* into strict v_policy from private.publication_schedule_policy policy where policy.singleton;
  v_now := pg_catalog.clock_timestamp();
  if p_operation in ('schedule','reschedule') then
    v_instant := private.resolve_publication_schedule_time_v1(
      p_local_scheduled_at,p_timezone_name,p_utc_offset_minutes);
    -- Calendar interval arithmetic must use UTC, never the caller's session zone.
    if v_instant < (((v_now at time zone 'UTC')+v_policy.min_lead) at time zone 'UTC')
       or v_instant > (((v_now at time zone 'UTC')+v_policy.max_horizon) at time zone 'UTC') then
      raise exception using errcode='22023', message='publication_schedule_time_bounds';
    end if;
  end if;
  if p_operation='retry' and (v_schedule.state<>'retryable_failed'
    or not v_schedule.retryable or v_schedule.attempt_count>=v_schedule.max_attempts) then
    raise exception using errcode='55000', message='publication_schedule_retry_forbidden';
  end if;
  if p_operation='reschedule' and (v_schedule.attempt_count>=v_schedule.max_attempts
    or (v_schedule.state='retryable_failed' and not v_schedule.retryable)) then
    raise exception using errcode='55000', message='publication_schedule_retry_forbidden';
  end if;

  if p_operation='schedule' then
    insert into private.publication_schedules(owner_id,draft_id,draft_revision,publish_command_id,
      request_fingerprint,scheduled_for,timezone_name,local_scheduled_at,utc_offset_minutes,max_attempts,next_attempt_at,
      signed_reel_source_asset_id,signed_reel_source_generation,signed_reel_source_fingerprint)
    values(v_actor,v_draft.id,v_draft.revision,pg_catalog.gen_random_uuid(),v_fingerprint,v_instant,
      p_timezone_name,p_local_scheduled_at,p_utc_offset_minutes,v_policy.max_attempts,v_instant,
      (v_reel_source->>'asset_id')::uuid,(v_reel_source->>'source_generation')::integer,v_reel_source->>'source_fingerprint')
    returning * into v_schedule;
  else
    update private.publication_schedules schedule set
      state=case when p_operation='cancel' then 'cancelled' else 'scheduled' end,
      -- Retry reuses the frozen target set; the next claim's token fences attempts.
      revision=schedule.revision+1,
      generation=case when p_operation='retry' then schedule.generation else schedule.generation+1 end,
      scheduled_for=case when p_operation='reschedule' then v_instant else schedule.scheduled_for end,
      timezone_name=case when p_operation='reschedule' then p_timezone_name else schedule.timezone_name end,
      local_scheduled_at=case when p_operation='reschedule' then p_local_scheduled_at else schedule.local_scheduled_at end,
      utc_offset_minutes=case when p_operation='reschedule' then p_utc_offset_minutes else schedule.utc_offset_minutes end,
      next_attempt_at=case when p_operation='reschedule' then v_instant
        when p_operation='retry' then greatest(v_now,schedule.scheduled_for) else schedule.next_attempt_at end,
      claim_token=null,claim_expires_at=null,retryable=false,last_error_code=null,updated_at=v_now
      where schedule.id=v_schedule.id returning schedule.* into v_schedule;
  end if;
  v_result := private.publication_schedule_json_v1(v_schedule);
  insert into private.publication_schedule_commands(owner_id,command_id,schedule_id,operation,fingerprint,result)
    values(v_actor,p_client_command_id,v_schedule.id,p_operation,v_fingerprint,v_result);
  return v_result;
end;
$function$;

-- Keep the original C1 guard and admit only one exact signed draft-to-post
-- link when the canonical draft, schedule, receipt and post already agree.
create or replace function private.guard_publication_draft_video_link_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_asset public.video_assets;
  v_draft private.publication_drafts;
begin
  if tg_op = 'UPDATE' and old.entity_type = 'publication_draft' then
    raise exception using errcode = '55000', message = 'publication_draft_video_link_immutable';
  end if;

  if new.entity_type = 'publication_draft' then
    select draft.* into v_draft
    from private.publication_drafts draft
    where draft.id = new.entity_id
    for update;
    if not found or v_draft.kind <> 'reel' or v_draft.state <> 'draft' then
      raise exception using errcode = '23503', message = 'publication_draft_not_found';
    end if;

    select asset.* into v_asset
    from public.video_assets asset
    where asset.id = new.asset_id
    for update;
    if not found then
      raise exception using errcode = '23503', message = 'publication_draft_video_asset_not_found';
    end if;
    if new.slot <> 'media'
       or new."position" <> 0
       or new.owner_id is distinct from v_asset.owner_id
       or v_draft.owner_id is distinct from v_asset.owner_id
       or v_asset.provider <> 'cloudflare_stream'
       or v_asset.purpose <> 'publication_draft_video'
       or v_asset.visibility <> 'private'
       or v_asset.lifecycle_contract_version <> 1
       or v_asset.status not in ('pending','uploading','processing','ready','failed')
       or v_asset.deleted_at is not null
       or v_asset.max_duration_seconds <> 60
       or v_asset.publication_draft_generation is null
       or v_asset.publication_draft_generation < 1 then
      raise exception using errcode = '23514', message = 'publication_draft_video_asset_invalid';
    end if;
    if v_asset.status = 'ready' and (
      nullif(pg_catalog.btrim(v_asset.cloudflare_uid),'') is null
      or v_asset.ready_at is null
      or v_asset.duration_seconds is null
      or v_asset.duration_seconds <= 0
      or v_asset.duration_seconds > v_asset.max_duration_seconds
      or v_asset.hls_url is not null
      or v_asset.dash_url is not null
      or v_asset.thumbnail_url is not null
      or v_asset.provider_metadata -> 'require_signed_urls' is distinct from 'true'::jsonb
    ) then
      raise exception using errcode = '23514', message = 'publication_draft_video_asset_invalid';
    end if;
    return new;
  end if;

  select asset.* into v_asset
  from public.video_assets asset
  where asset.id = new.asset_id
  for update;
  if found and v_asset.purpose = 'publication_draft_video' then
    -- Only the exact receipt-bound draft-to-post transfer may link this signed asset.
    if tg_op='UPDATE' or new.entity_type<>'video_post' or new.slot<>'video'
      or new.position<>0 or new.owner_id is distinct from v_asset.owner_id
      or v_asset.status<>'ready' or v_asset.visibility<>'private'
      or v_asset.deleted_at is not null or v_asset.provider<>'cloudflare_stream'
      or v_asset.provider_metadata->'require_signed_urls' is distinct from 'true'::jsonb
      or v_asset.hls_url is not null or v_asset.dash_url is not null or v_asset.thumbnail_url is not null
      or exists(select 1 from public.video_asset_links link where link.asset_id=v_asset.id)
      or not exists(select 1 from private.publication_receipts receipt
        join private.publication_drafts draft on draft.id=receipt.draft_id
        join private.publication_schedules schedule on schedule.draft_id=draft.id
          and schedule.publish_command_id=receipt.client_command_id
        join public.videos post on post.id=receipt.post_id
        where receipt.kind='reel' and receipt.operation='draft' and receipt.post_id=new.entity_id
          and receipt.owner_id=new.owner_id and receipt.ordered_asset_ids=array[v_asset.id]
          and draft.owner_id=new.owner_id and draft.kind='reel' and draft.state='published'
          and draft.published_post_id=new.entity_id and draft.revision=receipt.draft_revision+1
          and schedule.owner_id=new.owner_id and schedule.state='published' and schedule.post_id=new.entity_id
          and schedule.draft_revision=receipt.draft_revision
          and schedule.signed_reel_source_asset_id=v_asset.id
          and schedule.signed_reel_source_generation=v_asset.publication_draft_generation
          and post.user_id=new.owner_id) then
      raise exception using errcode='23514',message='publication_draft_video_entity_required';
    end if;
    perform private.require_publication_reel_schedule_policy_v1();
  end if;
  return new;
end;
$function$;

-- The playback and analysis control planes share this one committed proof.
-- It remains valid for prior successful posts if scheduling is subsequently disabled.
create function private.committed_signed_reel_asset_v1(p_video_id uuid)
returns uuid language sql stable security invoker set search_path='' as $function$
  select case when pg_catalog.count(*)=1 then (pg_catalog.array_agg(asset.id))[1] else null end
  from public.videos post
  join private.publication_receipts receipt on receipt.post_id=post.id and receipt.owner_id=post.user_id
    and receipt.operation='draft' and receipt.kind='reel'
  join private.publication_drafts draft on draft.id=receipt.draft_id and draft.owner_id=receipt.owner_id
    and draft.kind='reel' and draft.state='published' and draft.published_post_id=post.id
    and draft.revision=receipt.draft_revision+1
  join private.publication_schedules schedule on schedule.draft_id=draft.id and schedule.owner_id=receipt.owner_id
    and schedule.publish_command_id=receipt.client_command_id and schedule.draft_revision=receipt.draft_revision
    and schedule.state='published' and schedule.post_id=post.id
  join public.video_asset_links link on link.entity_type='video_post' and link.entity_id=post.id
    and link.owner_id=receipt.owner_id and link.slot='video' and link.position=0
  join public.video_assets asset on asset.id=link.asset_id and asset.owner_id=receipt.owner_id
    and asset.id=schedule.signed_reel_source_asset_id
    and asset.publication_draft_generation=schedule.signed_reel_source_generation
  where post.id=p_video_id and receipt.ordered_asset_ids=array[asset.id]
    and asset.provider='cloudflare_stream' and asset.purpose='publication_draft_video'
    and asset.visibility='private' and asset.status='ready' and asset.deleted_at is null
    and asset.ready_at is not null and asset.duration_seconds>0 and asset.duration_seconds<=60
    and asset.lifecycle_contract_version=1 and nullif(pg_catalog.btrim(asset.cloudflare_uid),'') is not null
    and asset.provider_metadata->'require_signed_urls'='true'::jsonb
    and asset.hls_url is null and asset.dash_url is null and asset.thumbnail_url is null
    and not exists(select 1 from public.video_asset_links other_link where other_link.asset_id=asset.id and other_link.id<>link.id)
    and post.video_url ~ ('^https://[a-z0-9]+[.]supabase[.]co/functions/v1/get-published-reel-playback/'||post.id::text||'/manifest[.]m3u8$')
    and post.thumbnail_url=pg_catalog.replace(post.video_url,'/manifest.m3u8','/thumbnail.jpg');
$function$;

-- Expose an asset reference only when the original canonical video RLS
-- predicate succeeds for the calling anon or authenticated identity.
create function public.get_published_reel_playback_v1(p_video_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $function$
declare v_post public.videos; v_asset_id uuid;
begin
  select * into v_post from public.videos where id=p_video_id;
  if not found or private.admin_content_is_visible('video',p_video_id) is distinct from true
    or private.video_can_view_owner(v_post.user_id) is distinct from true then return null; end if;
  v_asset_id:=private.committed_signed_reel_asset_v1(p_video_id);
  if v_asset_id is null then return null; end if;
  return pg_catalog.jsonb_build_object('post_id',p_video_id,'asset_id',v_asset_id,'owner_id',v_post.user_id);
end;
$function$;

create or replace function public.prepare_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_kind text; v_schedule private.publication_schedules; v_source jsonb;
begin
  perform private.require_publication_service_v1();
  select draft.kind into v_kind from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id where schedule.id=p_schedule_id;
  if v_kind is distinct from 'reel' then
    return public.prepare_publication_schedule_b2_core_v1(p_schedule_id,p_generation,p_claim_token);
  end if;
  v_schedule:=private.require_publication_claim_v1(p_schedule_id,p_generation,p_claim_token);
  perform private.require_publication_reel_schedule_policy_v1();
  perform private.require_signed_reel_public_owner_v1(v_schedule.owner_id);
  v_source:=private.require_publication_reel_source_v1(v_schedule.owner_id,v_schedule.draft_id,p_schedule_id,p_generation);
  perform private.require_signed_reel_frozen_source_v1(v_schedule,v_source);
  if v_schedule.state not in ('claimed','publishing') then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  if v_schedule.state='claimed' then
    update private.publication_schedules set state='publishing' where id=p_schedule_id;
    insert into private.publication_schedule_attempts(schedule_id,generation,claim_token,event)
      values(p_schedule_id,p_generation,p_claim_token,'prepared');
  end if;
  return pg_catalog.jsonb_build_object('schedule_id',p_schedule_id,'generation',p_generation,
    'claim_expires_at',v_schedule.claim_expires_at,'adapter_kind','signed_reel_commit_v1');
end;
$function$;

-- Actor, draft, asset, claim and receipt are entirely DB-derived. One SQL
-- transaction creates the canonical post and transfers the existing Stream link.
create or replace function public.publish_publication_schedule_v1(
  p_schedule_id uuid,p_generation bigint,p_claim_token uuid
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_kind text; v_draft_id uuid; v_schedule private.publication_schedules;
  v_draft private.publication_drafts; v_receipt private.publication_receipts;
  v_source jsonb; v_asset_id uuid; v_post_id uuid; v_project_url text; v_fingerprint text;
begin
  perform private.require_publication_service_v1();
  select draft.kind,schedule.draft_id into v_kind,v_draft_id from private.publication_schedules schedule
    join private.publication_drafts draft on draft.id=schedule.draft_id where schedule.id=p_schedule_id;
  if v_kind is distinct from 'reel' then
    return public.publish_publication_schedule_b2_core_v1(p_schedule_id,p_generation,p_claim_token);
  end if;
  perform private.lock_publication_draft_v1(v_draft_id);
  select * into v_schedule from private.publication_schedules where id=p_schedule_id for update;
  if v_schedule.state='published' and v_schedule.generation=p_generation and v_schedule.claim_token=p_claim_token then
    if v_schedule.post_id is null or v_schedule.signed_reel_source_asset_id is null
      or private.committed_signed_reel_asset_v1(v_schedule.post_id) is distinct from v_schedule.signed_reel_source_asset_id then
      raise exception using errcode='P0002',message='publication_receipt_target_missing';
    end if;
    return pg_catalog.jsonb_build_object('schedule_id',p_schedule_id,'generation',p_generation,'state','published','post_id',v_schedule.post_id);
  end if;
  v_schedule:=private.require_publication_claim_v1(p_schedule_id,p_generation,p_claim_token,false);
  if v_schedule.state<>'publishing' then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  perform private.require_publication_reel_schedule_policy_v1();
  perform private.require_signed_reel_public_owner_v1(v_schedule.owner_id);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-command:'||v_schedule.owner_id::text||':'||v_schedule.publish_command_id::text,0));
  select * into v_receipt from private.publication_receipts where owner_id=v_schedule.owner_id
    and client_command_id=v_schedule.publish_command_id for update;
  if found then raise exception using errcode='23505',message='publication_receipt_conflict'; end if;
  select * into strict v_draft from private.publication_drafts where id=v_schedule.draft_id for update;
  v_source:=private.require_publication_reel_source_v1(v_schedule.owner_id,v_schedule.draft_id,p_schedule_id,p_generation);
  perform private.require_signed_reel_frozen_source_v1(v_schedule,v_source);
  v_asset_id:=v_schedule.signed_reel_source_asset_id;
  if not exists(select 1 from public.video_assets asset where asset.id=v_asset_id and asset.deleted_at is null
    and asset.lifecycle_contract_version=1 and asset.visibility='private' and asset.status='ready')
    or nullif(pg_catalog.btrim(v_draft.caption),'') is null then
    raise exception using errcode='23514',message='publication_reel_schedule_source_invalid';
  end if;
  select pg_catalog.rtrim(ds.decrypted_secret,'/') into strict v_project_url from vault.decrypted_secrets ds
    where ds.name='call_dispatch_project_url';
  if v_project_url !~ '^https://[a-z0-9]+[.]supabase[.]co$' then
    raise exception using errcode='55000',message='publication_reel_playback_origin_invalid';
  end if;
  v_post_id:=pg_catalog.gen_random_uuid();
  insert into public.videos(id,user_id,video_url,thumbnail_url,caption,music)
  values(v_post_id,v_schedule.owner_id,
    v_project_url||'/functions/v1/get-published-reel-playback/'||v_post_id::text||'/manifest.m3u8',
    v_project_url||'/functions/v1/get-published-reel-playback/'||v_post_id::text||'/thumbnail.jpg',
    v_draft.caption,coalesce(nullif(pg_catalog.btrim(v_draft.music),''),'Sin musica'));
  if private.admin_content_is_visible('video',v_post_id) is distinct from true then
    raise exception using errcode='42501',message='content_blocked';
  end if;
  v_fingerprint:=private.publication_draft_payload_fingerprint_v1('publish','reel',v_draft.caption,v_draft.music,
    v_draft.composition,array[v_asset_id],v_schedule.draft_revision,v_draft.id);
  insert into private.publication_receipts(owner_id,client_command_id,operation,kind,draft_id,draft_revision,
    ordered_asset_ids,request_fingerprint,post_id)
  values(v_schedule.owner_id,v_schedule.publish_command_id,'draft','reel',v_draft.id,v_schedule.draft_revision,
    array[v_asset_id],v_fingerprint,v_post_id);
  update private.publication_schedules set state='published',post_id=v_post_id,retryable=false,last_error_code=null,
    revision=revision+1,updated_at=pg_catalog.clock_timestamp() where id=p_schedule_id;
  update private.publication_drafts set state='published',published_post_id=v_post_id,
    published_at=pg_catalog.clock_timestamp(),revision=revision+1,updated_at=pg_catalog.clock_timestamp()
    where id=v_draft.id and revision=v_schedule.draft_revision;
  if not found then raise exception using errcode='40001',message='publication_draft_revision_conflict'; end if;
  delete from public.video_asset_links where entity_type='publication_draft' and entity_id=v_draft.id
    and asset_id=v_asset_id and owner_id=v_schedule.owner_id and slot='media' and position=0;
  if not found then raise exception using errcode='23505',message='publication_schedule_identity_conflict'; end if;
  insert into public.video_asset_links(asset_id,owner_id,entity_type,entity_id,slot,position)
    values(v_asset_id,v_schedule.owner_id,'video_post',v_post_id,'video',0);
  if private.committed_signed_reel_asset_v1(v_post_id) is distinct from v_asset_id then
    raise exception using errcode='23505',message='publication_schedule_identity_conflict';
  end if;
  -- Reconcile the canonical post-trigger analyzers after the receipt and link exist.
  -- The strictly later analysis migration provides this exact private function.
  perform private.reconcile_committed_signed_reel_analysis_v1(v_post_id);
  if v_schedule.claim_expires_at<=pg_catalog.clock_timestamp() then
    raise exception using errcode='40001',message='publication_schedule_fence_invalid';
  end if;
  insert into private.publication_schedule_attempts(schedule_id,generation,claim_token,event)
    values(p_schedule_id,p_generation,p_claim_token,'published');
  return pg_catalog.jsonb_build_object('schedule_id',p_schedule_id,'generation',p_generation,'state','published','post_id',v_post_id);
end;
$function$;

revoke all on function private.require_signed_reel_public_owner_v1(uuid),
  private.require_signed_reel_frozen_source_v1(private.publication_schedules,jsonb),
  private.committed_signed_reel_asset_v1(uuid),
  private.require_publication_reel_schedule_policy_v1(),
  private.execute_publication_schedule_command_b2_core_v1(text,uuid,bigint,uuid,timestamp,text,integer),
  private.guard_publication_draft_video_link_v1()
  from public,anon,authenticated,service_role;
-- Authenticated owner capability uses the very same fixed-off policy gate.
create function public.get_my_publication_reel_schedule_capability_v1()
returns boolean language plpgsql stable security definer set search_path='' as $function$
begin
  if auth.uid() is null then return false; end if;
  begin
    perform private.require_publication_reel_schedule_policy_v1();
  exception when sqlstate '55000' then return false;
  end;
  return exists(select 1 from public.user_profiles profile
    where profile.id=auth.uid() and profile.is_private=false);
end;
$function$;
revoke all on function public.get_my_publication_reel_schedule_capability_v1()
  from public,anon,authenticated,service_role;
grant execute on function public.get_my_publication_reel_schedule_capability_v1() to authenticated;

revoke all on function public.get_published_reel_playback_v1(uuid),
  public.prepare_publication_schedule_v1(uuid,bigint,uuid),public.publish_publication_schedule_v1(uuid,bigint,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_published_reel_playback_v1(uuid) to anon,authenticated;
grant execute on function public.prepare_publication_schedule_v1(uuid,bigint,uuid),
  public.publish_publication_schedule_v1(uuid,bigint,uuid) to service_role;
commit;
