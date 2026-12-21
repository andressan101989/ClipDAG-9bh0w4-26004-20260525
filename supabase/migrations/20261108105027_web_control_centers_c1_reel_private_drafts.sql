begin;

-- WEB-CONTROL-CENTERS-C1
-- Extend the canonical B1/B2 private-draft authority with one owner-only
-- private Stream reservation. This migration intentionally creates no Feed
-- post, publication receipt, Reel schedule, provider request, or public URL.

alter table private.publication_drafts
  drop constraint publication_drafts_kind_check;

alter table private.publication_drafts
  add constraint publication_drafts_kind_check check (
    kind in ('photo','carousel','reel')
  ),
  add constraint publication_drafts_reel_state_check check (
    kind <> 'reel' or state <> 'published'
  );

-- Image reservations remain valid only for photo/carousel drafts. Reel media
-- is owned exclusively by the private Stream link authority below.
create or replace function private.guard_publication_draft_media_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_asset public.media_assets;
  v_draft private.publication_drafts;
begin
  if tg_op = 'UPDATE' and old.entity_type = 'publication_draft' then
    raise exception using errcode = '55000', message = 'publication_draft_media_link_immutable';
  end if;
  if new.entity_type <> 'publication_draft' then return new; end if;
  if new.slot <> 'media' or new.position < 0 then
    raise exception using errcode = '23514', message = 'publication_draft_media_shape_invalid';
  end if;

  select draft.* into v_draft
  from private.publication_drafts draft
  where draft.id = new.entity_id
  for key share;
  if not found or v_draft.state <> 'draft' then
    raise exception using errcode = '23503', message = 'publication_draft_not_found';
  end if;
  if v_draft.kind not in ('photo','carousel') then
    raise exception using errcode = '23514', message = 'publication_draft_media_kind_mismatch';
  end if;

  select asset.* into v_asset
  from public.media_assets asset
  where asset.id = new.asset_id
  for key share;
  if not found then
    raise exception using errcode = '23503', message = 'publication_draft_media_not_found';
  end if;
  if v_asset.owner_id is distinct from v_draft.owner_id then
    raise exception using errcode = '42501', message = 'publication_draft_media_cross_owner';
  end if;
  if v_asset.provider <> 'r2'
     or v_asset.media_kind <> 'image'
     or v_asset.status <> 'ready'
     or v_asset.visibility <> 'private'
     or v_asset.public_url is not null then
    raise exception using errcode = '23514', message = 'publication_draft_media_not_private_ready';
  end if;
  if (v_draft.kind = 'photo' and (v_asset.purpose <> 'post_image' or new.position <> 0))
     or (v_draft.kind = 'carousel' and (v_asset.purpose <> 'carousel_image' or new.position > 9)) then
    raise exception using errcode = '23514', message = 'publication_draft_media_kind_mismatch';
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_publication_draft_media_v1()
  from public, anon, authenticated, service_role;

-- Extend the latest Story-era Stream contract. publication_draft_video is a
-- signed-private 60-second lane from allocation through READY.
alter table public.video_assets
  add column publication_draft_generation integer;

alter table public.video_assets
  drop constraint video_assets_purpose_check,
  drop constraint video_assets_duration_limit_check,
  drop constraint video_assets_creator_premium_contract_check,
  drop constraint video_assets_ready_invariants_check;

alter table public.video_assets
  add constraint video_assets_purpose_check check (
    purpose in (
      'feed_video','business_library','creator_premium_video','story_video',
      'publication_draft_video'
    )
  ),
  add constraint video_assets_duration_limit_check check (
    (purpose = 'creator_premium_video' and max_duration_seconds between 1 and 180)
    or (purpose = 'story_video' and max_duration_seconds = 15)
    or (purpose = 'publication_draft_video' and max_duration_seconds = 60)
    or (purpose not in ('creator_premium_video','story_video','publication_draft_video')
      and max_duration_seconds between 1 and 60)
  ),
  add constraint video_assets_creator_premium_contract_check check (
    purpose not in ('creator_premium_video','story_video','publication_draft_video')
    or (
      provider = 'cloudflare_stream'
      and visibility = 'private'
      and mime_type in ('video/mp4','video/quicktime','video/webm')
      and size_bytes between 1 and 200000000
      and (
        (purpose = 'creator_premium_video' and max_duration_seconds between 1 and 180)
        or (purpose = 'story_video' and max_duration_seconds = 15)
        or (purpose = 'publication_draft_video' and max_duration_seconds = 60)
      )
    )
  ),
  add constraint video_assets_ready_invariants_check check (
    (
      status = 'ready'
      and nullif(pg_catalog.btrim(cloudflare_uid),'') is not null
      and ready_at is not null
      and duration_seconds is not null
      and duration_seconds > 0
      and duration_seconds <= max_duration_seconds
      and (
        (
          purpose in ('creator_premium_video','story_video','publication_draft_video')
          and visibility = 'private'
          and hls_url is null
          and dash_url is null
          and thumbnail_url is null
          and (provider_metadata -> 'require_signed_urls' = 'true'::jsonb) is true
        )
        or (
          purpose not in ('creator_premium_video','story_video','publication_draft_video')
          and hls_url is not null
          and hls_url ~ '^https://'
          and (dash_url is null or dash_url ~ '^https://')
          and (thumbnail_url is null or thumbnail_url ~ '^https://')
        )
      )
    )
    or (
      status <> 'ready'
      and hls_url is null
      and dash_url is null
      and thumbnail_url is null
    )
  ),
  add constraint video_assets_publication_draft_generation_check check (
    (
      purpose = 'publication_draft_video'
      and publication_draft_generation is not null
      and publication_draft_generation >= 1
    )
    or (
      purpose <> 'publication_draft_video'
      and publication_draft_generation is null
    )
  );

create or replace function public.reserve_stream_upload_asset(
  p_asset_id uuid,
  p_owner_id uuid,
  p_mime_type text,
  p_size_bytes bigint,
  p_original_filename text,
  p_purpose text
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_recent_count integer;
  v_active_count integer;
  v_publication_draft_generation integer;
begin
  if p_asset_id is null
     or p_owner_id is null
     or p_purpose not in (
       'feed_video','business_library','creator_premium_video','story_video',
       'publication_draft_video'
     )
     or p_mime_type not in ('video/mp4','video/quicktime','video/webm')
     or p_size_bytes not between 1 and 200000000 then
    raise exception using errcode = '22023', message = 'invalid_stream_reservation';
  end if;

  if p_purpose = 'publication_draft_video' then
    begin
      v_publication_draft_generation := nullif(
        pg_catalog.current_setting('nelyon.publication_draft_generation',true),''
      )::integer;
    exception when others then
      raise exception using errcode = '22023', message = 'invalid_stream_reservation';
    end;
    if v_publication_draft_generation is null
       or v_publication_draft_generation < 1 then
      raise exception using errcode = '22023', message = 'invalid_stream_reservation';
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_owner_id::text,0)
  );
  select pg_catalog.count(*) into v_recent_count
  from public.video_assets asset
  where asset.owner_id = p_owner_id
    and asset.created_at >= pg_catalog.now() - interval '60 seconds';
  if v_recent_count >= 5 then return 'rate_limited'; end if;

  select pg_catalog.count(*) into v_active_count
  from public.video_assets asset
  where asset.owner_id = p_owner_id
    and asset.status in ('pending','uploading','processing');
  if v_active_count >= 3 then return 'active_limit_reached'; end if;

  insert into public.video_assets(
    id,owner_id,provider,purpose,visibility,status,mime_type,size_bytes,
    original_filename,max_duration_seconds,upload_expires_at,
    lifecycle_contract_version,publication_draft_generation
  ) values (
    p_asset_id,p_owner_id,'cloudflare_stream',p_purpose,
    case when p_purpose in (
      'creator_premium_video','story_video','publication_draft_video'
    ) then 'private' else 'public' end,
    'pending',p_mime_type,p_size_bytes,p_original_filename,
    case
      when p_purpose = 'creator_premium_video' then 180
      when p_purpose = 'story_video' then 15
      when p_purpose = 'publication_draft_video' then 60
      else 60
    end,
    pg_catalog.clock_timestamp() + interval '15 minutes',1,
    case when p_purpose = 'publication_draft_video'
      then v_publication_draft_generation else null end
  );
  return 'created';
end;
$function$;

revoke all on function public.reserve_stream_upload_asset(uuid,uuid,text,bigint,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_stream_upload_asset(uuid,uuid,text,bigint,text,text)
  to service_role;

alter table public.video_asset_links
  drop constraint video_asset_links_entity_type_check;

alter table public.video_asset_links
  add constraint video_asset_links_entity_type_check check (
    entity_type in (
      'video_post','story','exclusive_content','ai_avatar',
      'creator_premium_content','publication_draft'
    )
  ),
  add constraint video_asset_links_publication_draft_shape_check check (
    entity_type <> 'publication_draft'
    or (slot = 'media' and "position" = 0)
  );

create unique index publication_draft_stream_video_draft_uidx
  on public.video_asset_links(entity_id)
  where entity_type = 'publication_draft' and slot = 'media' and "position" = 0;

create unique index publication_draft_stream_video_asset_uidx
  on public.video_asset_links(asset_id)
  where entity_type = 'publication_draft';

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
    raise exception using errcode = '23514', message = 'publication_draft_video_entity_required';
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_publication_draft_video_link_v1()
  from public, anon, authenticated, service_role;

create trigger video_asset_links_guard_publication_draft_video_c1
before insert or update on public.video_asset_links
for each row execute function private.guard_publication_draft_video_link_v1();

-- Preserve READY-only behavior for every existing entity. The sole exception
-- permits a Reel draft reservation to survive the canonical upload lifecycle.
create or replace function private.guard_video_asset_link_lifecycle_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_status text;
  v_purpose text;
begin
  select asset.status,asset.purpose into v_status,v_purpose
  from public.video_assets asset
  where asset.id = new.asset_id
  for update;
  if not found then return new; end if;

  if new.entity_type = 'publication_draft'
     and v_purpose = 'publication_draft_video' then
    if v_status not in ('pending','uploading','processing','ready','failed') then
      raise exception using errcode = '55000', message = 'video_asset_link_lifecycle_invalid';
    end if;
    return new;
  end if;

  if v_status <> 'ready' then
    raise exception using errcode = '55000', message = 'video_asset_link_lifecycle_invalid';
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_video_asset_link_lifecycle_v1()
  from public, anon, authenticated, service_role;

-- Service-owned allocation/replacement core. The caller boundary supplies an
-- already authenticated owner, but this function independently proves that
-- owner against the locked draft and never trusts a client-owned link.
create or replace function private.reserve_publication_draft_video_upload_v1(
  p_owner_id uuid,
  p_draft_id uuid,
  p_asset_id uuid,
  p_mime_type text,
  p_size_bytes bigint,
  p_original_filename text,
  p_expected_asset_id uuid,
  p_generation integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_draft private.publication_drafts;
  v_existing public.video_assets;
  v_existing_generation integer;
  v_reservation text;
  v_cleanup text;
begin
  if p_owner_id is null
     or p_draft_id is null
     or p_asset_id is null
     or p_generation is null
     or p_generation < 1
     or p_mime_type not in ('video/mp4','video/quicktime','video/webm')
     or p_size_bytes not between 1 and 200000000
     or nullif(pg_catalog.btrim(coalesce(p_original_filename,'')),'') is null then
    raise exception using errcode = '22023', message = 'publication_draft_video_reservation_invalid';
  end if;

  perform private.lock_publication_draft_v1(p_draft_id);
  select draft.* into v_draft
  from private.publication_drafts draft
  where draft.id = p_draft_id
    and draft.owner_id = p_owner_id
  for update;
  if not found or v_draft.kind <> 'reel' or v_draft.state <> 'draft' then
    raise exception using errcode = '42501', message = 'publication_draft_video_forbidden';
  end if;

  select asset.* into v_existing
  from public.video_asset_links link
  join public.video_assets asset on asset.id = link.asset_id
  where link.entity_type = 'publication_draft'
    and link.entity_id = p_draft_id
    and link.slot = 'media'
    and link."position" = 0
  for update of link,asset;

  if found then
    if v_existing.owner_id is distinct from p_owner_id
       or v_existing.purpose <> 'publication_draft_video'
       or v_existing.visibility <> 'private' then
      raise exception using errcode = '55000', message = 'publication_draft_video_contract_invalid';
    end if;
    v_existing_generation := v_existing.publication_draft_generation;
    if v_existing_generation is null or v_existing_generation < 1 then
      raise exception using errcode = '55000', message = 'publication_draft_video_contract_invalid';
    end if;

    if v_existing.id = p_asset_id then
      if p_generation = v_existing_generation
         and (p_expected_asset_id is null or p_expected_asset_id = v_existing.id)
         and v_existing.mime_type = p_mime_type
         and v_existing.size_bytes = p_size_bytes
         and v_existing.original_filename is not distinct from p_original_filename then
        return 'reserved';
      end if;
      return 'generation_conflict';
    end if;

    if p_expected_asset_id is distinct from v_existing.id
       or p_generation <> v_existing_generation + 1 then
      return 'generation_conflict';
    end if;
    if not (
      v_existing.status = 'failed'
      or (
        v_existing.status in ('pending','uploading')
        and v_existing.upload_expires_at is not null
        and v_existing.upload_expires_at <= pg_catalog.clock_timestamp()
      )
    ) then
      return 'active_upload_exists';
    end if;
  else
    if p_expected_asset_id is not null or p_generation <> 1 then
      return 'generation_conflict';
    end if;
  end if;

  if exists (select 1 from public.video_assets asset where asset.id = p_asset_id) then
    return 'generation_conflict';
  end if;

  perform pg_catalog.set_config(
    'nelyon.publication_draft_generation',p_generation::text,true
  );
  v_reservation := public.reserve_stream_upload_asset(
    p_asset_id,p_owner_id,p_mime_type,p_size_bytes,p_original_filename,
    'publication_draft_video'
  );
  perform pg_catalog.set_config('nelyon.publication_draft_generation','',true);
  if v_reservation <> 'created' then
    return v_reservation;
  end if;

  update public.video_assets asset
  set provider_metadata = asset.provider_metadata || pg_catalog.jsonb_build_object(
        'publication_draft_id',p_draft_id,
        'require_signed_urls',true
      ),
      publication_draft_generation = p_generation,
      updated_at = pg_catalog.clock_timestamp()
  where asset.id = p_asset_id
    and asset.owner_id = p_owner_id
    and asset.purpose = 'publication_draft_video';
  if not found then
    raise exception using errcode = '55000', message = 'publication_draft_video_reservation_failed';
  end if;

  if v_existing.id is not null then
    delete from public.video_asset_links link
    where link.asset_id = v_existing.id
      and link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id
      and link.slot = 'media'
      and link."position" = 0;
    if not found then
      raise exception using errcode = '40001', message = 'publication_draft_video_generation_conflict';
    end if;
    v_cleanup := private.schedule_video_asset_deletion_v1(
      v_existing.id,p_owner_id,'publication_draft_video'
    );
    if v_cleanup <> 'scheduled' then
      raise exception using errcode = '55000', message = 'publication_draft_video_cleanup_failed';
    end if;
  end if;

  insert into public.video_asset_links(
    asset_id,owner_id,entity_type,entity_id,slot,"position"
  ) values (
    p_asset_id,p_owner_id,'publication_draft',p_draft_id,'media',0
  );
  return 'created';
end;
$function$;

revoke all on function private.reserve_publication_draft_video_upload_v1(
  uuid,uuid,uuid,text,bigint,text,uuid,integer
) from public, anon, authenticated, service_role;

-- Authenticated authorization is intentionally separate from service-owned
-- allocation so the Edge boundary can prove its caller without exposing the
-- private reservation authority or draft table.
create or replace function public.authorize_my_publication_draft_video_upload_v1(
  p_draft_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select auth.uid() is not null and exists (
    select 1
    from private.publication_drafts draft
    where draft.id = p_draft_id
      and draft.owner_id = auth.uid()
      and draft.kind = 'reel'
      and draft.state = 'draft'
  )
$function$;

revoke all on function public.authorize_my_publication_draft_video_upload_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.authorize_my_publication_draft_video_upload_v1(uuid)
  to authenticated;

-- PostgREST-visible service wrapper used by create-stream-upload. Success is
-- fenced by the exact asset and generation the Edge function requested.
create or replace function public.reserve_publication_draft_video_upload_v1(
  p_owner_id uuid,
  p_draft_id uuid,
  p_asset_id uuid,
  p_mime_type text,
  p_size_bytes bigint,
  p_original_filename text,
  p_expected_asset_id uuid,
  p_generation integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_status text;
begin
  v_status := private.reserve_publication_draft_video_upload_v1(
    p_owner_id,p_draft_id,p_asset_id,p_mime_type,p_size_bytes,
    p_original_filename,p_expected_asset_id,p_generation
  );
  return pg_catalog.jsonb_build_object(
    'status',v_status,
    'asset_id',p_asset_id,
    'generation',p_generation
  );
end;
$function$;

revoke all on function public.reserve_publication_draft_video_upload_v1(
  uuid,uuid,uuid,text,bigint,text,uuid,integer
) from public, anon, authenticated, service_role;
grant execute on function public.reserve_publication_draft_video_upload_v1(
  uuid,uuid,uuid,text,bigint,text,uuid,integer
) to service_role;

-- Owners access Reel draft media only through safe RPC projection/Edge
-- boundaries. Direct table reads remain hidden even from the owning account.
drop policy if exists video_assets_select_own on public.video_assets;
create policy video_assets_select_own on public.video_assets
for select to authenticated
using (
  owner_id = (select auth.uid())
  and purpose not in ('creator_premium_video','publication_draft_video')
);

drop policy if exists video_asset_links_select_own on public.video_asset_links;
create policy video_asset_links_select_own on public.video_asset_links
for select to authenticated
using (
  owner_id = (select auth.uid())
  and entity_type not in ('creator_premium_content','publication_draft')
);

-- Safe canonical projection. It intentionally contains no provider locator,
-- upload capability, playback capability, filename, or raw provider detail.
create or replace function private.publication_draft_json_v1(
  p_draft private.publication_drafts
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select pg_catalog.jsonb_build_object(
    'id',p_draft.id,
    'client_request_id',p_draft.client_request_id,
    'kind',p_draft.kind,
    'caption',p_draft.caption,
    'music',p_draft.music,
    'composition',p_draft.composition,
    'state',p_draft.state,
    'revision',p_draft.revision,
    'published_post_id',p_draft.published_post_id,
    'asset_ids',case when p_draft.kind = 'reel' then coalesce((
      select pg_catalog.jsonb_agg(link.asset_id order by link."position")
      from public.video_asset_links link
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft.id
        and link.slot = 'media'
    ),'[]'::jsonb) else coalesce((
      select pg_catalog.jsonb_agg(link.asset_id order by link.position)
      from public.media_asset_links link
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft.id
        and link.slot = 'media'
    ),'[]'::jsonb) end,
    'media',coalesce((
      select pg_catalog.jsonb_agg(media.descriptor order by media.position)
      from (
        select link.position,
          pg_catalog.jsonb_build_object(
            'asset_id',asset.id,'provider',asset.provider,
            'media_kind',asset.media_kind,'purpose',asset.purpose,
            'status',asset.status,'position',link.position
          ) as descriptor
        from public.media_asset_links link
        join public.media_assets asset on asset.id = link.asset_id
        where p_draft.kind <> 'reel'
          and link.entity_type = 'publication_draft'
          and link.entity_id = p_draft.id
          and link.slot = 'media'
        union all
        select link."position",
          pg_catalog.jsonb_build_object(
            'asset_id',asset.id,'provider','stream',
            'media_kind','video','purpose',asset.purpose,
            'status',asset.status,'position',link."position"
          ) as descriptor
        from public.video_asset_links link
        join public.video_assets asset on asset.id = link.asset_id
        where p_draft.kind = 'reel'
          and link.entity_type = 'publication_draft'
          and link.entity_id = p_draft.id
          and link.slot = 'media'
      ) media
    ),'[]'::jsonb),
    'video_status',case when p_draft.kind = 'reel' then (
      select asset.status
      from public.video_asset_links link
      join public.video_assets asset on asset.id = link.asset_id
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft.id
        and link.slot = 'media'
        and link."position" = 0
    ) else null end,
    'video_error_code',case when p_draft.kind = 'reel' then (
      select asset.error_code
      from public.video_asset_links link
      join public.video_assets asset on asset.id = link.asset_id
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft.id
        and link.slot = 'media'
        and link."position" = 0
    ) else null end,
    'video_generation',case when p_draft.kind = 'reel' then (
      select asset.publication_draft_generation
      from public.video_asset_links link
      join public.video_assets asset on asset.id = link.asset_id
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft.id
        and link.slot = 'media'
        and link."position" = 0
    ) else null end,
    'created_at',p_draft.created_at,
    'updated_at',p_draft.updated_at,
    'published_at',p_draft.published_at,
    'deleted_at',p_draft.deleted_at
  )
$function$;

revoke all on function private.publication_draft_json_v1(private.publication_drafts)
  from public, anon, authenticated, service_role;

create or replace function public.create_my_publication_draft_v1(
  p_client_request_id uuid,
  p_kind text,
  p_caption text,
  p_music text,
  p_composition jsonb,
  p_asset_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_caption text := pg_catalog.btrim(coalesce(p_caption,''));
  v_music text := coalesce(nullif(pg_catalog.btrim(coalesce(p_music,'')),''),'Sin musica');
  v_composition jsonb := coalesce(p_composition,'{}'::jsonb);
  v_fingerprint text;
  v_command private.publication_draft_commands;
  v_existing private.publication_drafts;
  v_created private.publication_drafts;
  v_result jsonb;
  v_position integer;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'publication_auth_required';
  end if;
  if p_client_request_id is null
     or p_kind not in ('photo','carousel','reel')
     or pg_catalog.char_length(v_caption) > 300
     or pg_catalog.char_length(v_music) > 300 then
    raise exception using errcode = '22023', message = 'publication_draft_invalid';
  end if;
  if not private.publication_draft_composition_safe_v1(v_composition) then
    raise exception using errcode = '22023', message = 'draft_composition_unsafe';
  end if;
  if p_kind = 'reel' then
    if p_asset_ids is null or pg_catalog.cardinality(p_asset_ids) <> 0 then
      raise exception using errcode = '22023', message = 'publication_asset_set_invalid';
    end if;
  else
    perform private.require_publication_asset_set_v1(v_actor,p_kind,p_asset_ids,'private');
  end if;

  v_fingerprint := private.publication_draft_payload_fingerprint_v1(
    'create',p_kind,v_caption,v_music,v_composition,p_asset_ids,null,null
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-draft-create:' || v_actor::text || ':' || p_client_request_id::text,0
  ));
  select command.* into v_command
  from private.publication_draft_commands command
  where command.owner_id = v_actor
    and command.client_mutation_id = p_client_request_id;
  if found then
    if v_command.operation is distinct from 'create'
       or v_command.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'publication_draft_idempotency_conflict';
    end if;
    return v_command.result_payload;
  end if;

  select draft.* into v_existing
  from private.publication_drafts draft
  where draft.owner_id = v_actor
    and draft.client_request_id = p_client_request_id;
  if found then
    raise exception using errcode = '55000', message = 'publication_draft_command_missing';
  end if;

  insert into private.publication_drafts(
    owner_id,client_request_id,kind,caption,music,composition,request_fingerprint
  ) values (
    v_actor,p_client_request_id,p_kind,v_caption,v_music,v_composition,v_fingerprint
  ) returning * into v_created;

  if p_kind in ('photo','carousel') then
    for v_position in 1..pg_catalog.cardinality(p_asset_ids) loop
      insert into public.media_asset_links(
        asset_id,entity_type,entity_id,slot,position
      ) values (
        p_asset_ids[v_position],'publication_draft',v_created.id,'media',v_position-1
      );
    end loop;
  end if;

  v_result := private.publication_draft_json_v1(v_created);
  insert into private.publication_draft_commands(
    owner_id,client_mutation_id,draft_id,operation,request_fingerprint,
    result_revision,result_state,result_payload
  ) values (
    v_actor,p_client_request_id,v_created.id,'create',v_fingerprint,1,'draft',v_result
  );
  return v_result;
end;
$function$;

create or replace function public.get_my_publication_draft_v1(p_draft_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_draft private.publication_drafts;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'publication_auth_required';
  end if;
  select draft.* into v_draft
  from private.publication_drafts draft
  where draft.id = p_draft_id
    and draft.owner_id = v_actor
    and draft.state <> 'deleted';
  if not found then
    raise exception using errcode = 'P0002', message = 'publication_draft_not_found';
  end if;
  return private.publication_draft_json_v1(v_draft);
end;
$function$;

create or replace function public.list_my_publication_drafts_v1(
  p_limit integer default 20,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_limit integer := greatest(1,least(coalesce(p_limit,20),50));
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'publication_auth_required';
  end if;
  if (p_cursor_updated_at is null) <> (p_cursor_id is null) then
    raise exception using errcode = '22023', message = 'publication_draft_cursor_invalid';
  end if;
  return query
  select private.publication_draft_json_v1(draft)
  from private.publication_drafts draft
  where draft.owner_id = v_actor
    and draft.state = 'draft'
    and (
      p_cursor_updated_at is null
      or (draft.updated_at,draft.id) < (p_cursor_updated_at,p_cursor_id)
    )
  order by draft.updated_at desc,draft.id desc
  limit v_limit;
end;
$function$;

create or replace function public.update_my_publication_draft_v1(
  p_draft_id uuid,
  p_expected_revision bigint,
  p_client_mutation_id uuid,
  p_kind text,
  p_caption text,
  p_music text,
  p_composition jsonb,
  p_asset_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_caption text := pg_catalog.btrim(coalesce(p_caption,''));
  v_music text := coalesce(nullif(pg_catalog.btrim(coalesce(p_music,'')),''),'Sin musica');
  v_composition jsonb := coalesce(p_composition,'{}'::jsonb);
  v_fingerprint text;
  v_command private.publication_draft_commands;
  v_draft private.publication_drafts;
  v_updated private.publication_drafts;
  v_result jsonb;
  v_old_assets uuid[];
  v_video_assets uuid[];
  v_asset_id uuid;
  v_position integer;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'publication_auth_required';
  end if;
  if p_draft_id is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or p_client_mutation_id is null
     or p_kind not in ('photo','carousel','reel')
     or pg_catalog.char_length(v_caption) > 300
     or pg_catalog.char_length(v_music) > 300 then
    raise exception using errcode = '22023', message = 'publication_draft_invalid';
  end if;
  if not private.publication_draft_composition_safe_v1(v_composition) then
    raise exception using errcode = '22023', message = 'draft_composition_unsafe';
  end if;

  perform private.lock_publication_draft_v1(p_draft_id);
  v_fingerprint := private.publication_draft_payload_fingerprint_v1(
    'update',p_kind,v_caption,v_music,v_composition,p_asset_ids,
    p_expected_revision,p_draft_id
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-draft-mutation:' || v_actor::text || ':' || p_client_mutation_id::text,0
  ));
  select command.* into v_command
  from private.publication_draft_commands command
  where command.owner_id = v_actor
    and command.client_mutation_id = p_client_mutation_id;
  if found then
    if v_command.operation <> 'update'
       or v_command.draft_id <> p_draft_id
       or v_command.request_fingerprint <> v_fingerprint then
      raise exception using errcode = '23505', message = 'draft_mutation_conflict';
    end if;
    return v_command.result_payload;
  end if;

  select draft.* into v_draft
  from private.publication_drafts draft
  where draft.id = p_draft_id
    and draft.owner_id = v_actor
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'publication_draft_not_found';
  end if;
  if v_draft.state <> 'draft' or v_draft.revision <> p_expected_revision then
    raise exception using errcode = '40001', message = 'publication_draft_revision_conflict';
  end if;
  if (v_draft.kind = 'reel') <> (p_kind = 'reel') then
    raise exception using errcode = '22023', message = 'publication_draft_kind_transition_invalid';
  end if;

  if p_kind = 'reel' then
    perform asset.id
    from public.video_assets asset
    where asset.id in (
      select link.asset_id
      from public.video_asset_links link
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft_id
    )
    order by asset.id
    for update;

    select pg_catalog.array_agg(link.asset_id order by link."position")
      into v_video_assets
    from public.video_asset_links link
    where link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id
      and link.slot = 'media';
    if p_asset_ids is null
       or pg_catalog.cardinality(p_asset_ids) > 1
       or coalesce(p_asset_ids,'{}'::uuid[])
          is distinct from coalesce(v_video_assets,'{}'::uuid[]) then
      raise exception using errcode = '22023', message = 'publication_asset_set_invalid';
    end if;
  else
    perform asset.id
    from public.media_assets asset
    where asset.id in (
      select link.asset_id
      from public.media_asset_links link
      where link.entity_type = 'publication_draft'
        and link.entity_id = p_draft_id
    ) or asset.id = any(p_asset_ids)
    order by asset.id
    for update;
    perform private.require_publication_asset_set_v1(
      v_actor,p_kind,p_asset_ids,'private'
    );
    select pg_catalog.array_agg(link.asset_id order by link.position)
      into v_old_assets
    from public.media_asset_links link
    where link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id;
    delete from public.media_asset_links link
    where link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id;
  end if;

  update private.publication_drafts draft
  set kind = p_kind,
      caption = v_caption,
      music = v_music,
      composition = v_composition,
      revision = draft.revision + 1,
      updated_at = pg_catalog.clock_timestamp()
  where draft.id = p_draft_id
    and draft.revision = p_expected_revision
  returning * into v_updated;
  if not found then
    raise exception using errcode = '40001', message = 'publication_draft_revision_conflict';
  end if;

  if p_kind in ('photo','carousel') then
    for v_position in 1..pg_catalog.cardinality(p_asset_ids) loop
      insert into public.media_asset_links(
        asset_id,entity_type,entity_id,slot,position
      ) values (
        p_asset_ids[v_position],'publication_draft',p_draft_id,'media',v_position-1
      );
    end loop;
  end if;

  v_result := private.publication_draft_json_v1(v_updated);
  insert into private.publication_draft_commands(
    owner_id,client_mutation_id,draft_id,operation,request_fingerprint,
    result_revision,result_state,result_payload
  ) values (
    v_actor,p_client_mutation_id,p_draft_id,'update',v_fingerprint,
    v_updated.revision,'draft',v_result
  );

  foreach v_asset_id in array coalesce(v_old_assets,'{}'::uuid[]) loop
    if not (v_asset_id = any(p_asset_ids)) then
      perform public.schedule_media_asset_deletion(v_asset_id,v_actor);
    end if;
  end loop;
  return v_result;
end;
$function$;

create or replace function public.delete_my_publication_draft_v1(
  p_draft_id uuid,
  p_expected_revision bigint,
  p_client_mutation_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_fingerprint text;
  v_command private.publication_draft_commands;
  v_draft private.publication_drafts;
  v_deleted private.publication_drafts;
  v_result jsonb;
  v_old_assets uuid[];
  v_old_video_assets uuid[];
  v_asset_id uuid;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'publication_auth_required';
  end if;
  if p_draft_id is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or p_client_mutation_id is null then
    raise exception using errcode = '22023', message = 'publication_draft_invalid';
  end if;

  perform private.lock_publication_draft_v1(p_draft_id);
  v_fingerprint := private.publication_draft_payload_fingerprint_v1(
    'delete','photo','','','{}'::jsonb,'{}'::uuid[],p_expected_revision,p_draft_id
  );
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'publication-draft-mutation:' || v_actor::text || ':' || p_client_mutation_id::text,0
  ));
  select command.* into v_command
  from private.publication_draft_commands command
  where command.owner_id = v_actor
    and command.client_mutation_id = p_client_mutation_id;
  if found then
    if v_command.operation <> 'delete'
       or v_command.draft_id <> p_draft_id
       or v_command.request_fingerprint <> v_fingerprint then
      raise exception using errcode = '23505', message = 'draft_mutation_conflict';
    end if;
    return v_command.result_payload;
  end if;

  select draft.* into v_draft
  from private.publication_drafts draft
  where draft.id = p_draft_id
    and draft.owner_id = v_actor
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'publication_draft_not_found';
  end if;
  if v_draft.state <> 'draft' or v_draft.revision <> p_expected_revision then
    raise exception using errcode = '40001', message = 'publication_draft_revision_conflict';
  end if;

  perform asset.id
  from public.media_assets asset
  where asset.id in (
    select link.asset_id
    from public.media_asset_links link
    where link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id
  )
  order by asset.id
  for update;
  perform asset.id
  from public.video_assets asset
  where asset.id in (
    select link.asset_id
    from public.video_asset_links link
    where link.entity_type = 'publication_draft'
      and link.entity_id = p_draft_id
  )
  order by asset.id
  for update;

  select pg_catalog.array_agg(link.asset_id order by link.position)
    into v_old_assets
  from public.media_asset_links link
  where link.entity_type = 'publication_draft'
    and link.entity_id = p_draft_id;
  select pg_catalog.array_agg(link.asset_id order by link."position")
    into v_old_video_assets
  from public.video_asset_links link
  where link.entity_type = 'publication_draft'
    and link.entity_id = p_draft_id;

  delete from public.media_asset_links link
  where link.entity_type = 'publication_draft'
    and link.entity_id = p_draft_id;
  delete from public.video_asset_links link
  where link.entity_type = 'publication_draft'
    and link.entity_id = p_draft_id;

  update private.publication_drafts draft
  set state = 'deleted',
      revision = draft.revision + 1,
      deleted_at = pg_catalog.clock_timestamp(),
      updated_at = pg_catalog.clock_timestamp()
  where draft.id = p_draft_id
    and draft.revision = p_expected_revision
  returning * into v_deleted;
  if not found then
    raise exception using errcode = '40001', message = 'publication_draft_revision_conflict';
  end if;

  v_result := private.publication_draft_json_v1(v_deleted);
  insert into private.publication_draft_commands(
    owner_id,client_mutation_id,draft_id,operation,request_fingerprint,
    result_revision,result_state,result_payload
  ) values (
    v_actor,p_client_mutation_id,p_draft_id,'delete',v_fingerprint,
    v_deleted.revision,'deleted',v_result
  );

  foreach v_asset_id in array coalesce(v_old_assets,'{}'::uuid[]) loop
    perform public.schedule_media_asset_deletion(v_asset_id,v_actor);
  end loop;
  foreach v_asset_id in array coalesce(v_old_video_assets,'{}'::uuid[]) loop
    if private.schedule_video_asset_deletion_v1(
      v_asset_id,v_actor,'publication_draft_video'
    ) <> 'scheduled' then
      raise exception using errcode = '55000', message = 'publication_draft_video_cleanup_failed';
    end if;
  end loop;
  return v_result;
end;
$function$;

-- B2 publication schedules remain image-only (photo/carousel). This trigger
-- is defense in depth for internal callers; the B2 owner authority already
-- validates the same image asset set before inserting a schedule.
create or replace function private.guard_publication_schedule_draft_kind_c1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_kind text;
begin
  select draft.kind into v_kind
  from private.publication_drafts draft
  where draft.id = new.draft_id
  for key share;
  if not found or v_kind not in ('photo','carousel') then
    raise exception using errcode = '23514', message = 'publication_asset_set_invalid';
  end if;
  return new;
end;
$function$;

revoke all on function private.guard_publication_schedule_draft_kind_c1()
  from public, anon, authenticated, service_role;

create trigger publication_schedules_guard_draft_kind_c1
before insert on private.publication_schedules
for each row execute function private.guard_publication_schedule_draft_kind_c1();

-- Re-assert the complete owner-RPC ACL after each CREATE OR REPLACE. PostgreSQL
-- preserves ACLs on replacement, but explicit revocation keeps the migration
-- reviewable and safe on every supported baseline.
revoke all on function public.create_my_publication_draft_v1(
  uuid,text,text,text,jsonb,uuid[]
) from public, anon, authenticated, service_role;
revoke all on function public.get_my_publication_draft_v1(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.list_my_publication_drafts_v1(integer,timestamptz,uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.update_my_publication_draft_v1(
  uuid,bigint,uuid,text,text,text,jsonb,uuid[]
) from public, anon, authenticated, service_role;
revoke all on function public.delete_my_publication_draft_v1(uuid,bigint,uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.create_my_publication_draft_v1(
  uuid,text,text,text,jsonb,uuid[]
) to authenticated;
grant execute on function public.get_my_publication_draft_v1(uuid)
  to authenticated;
grant execute on function public.list_my_publication_drafts_v1(integer,timestamptz,uuid)
  to authenticated;
grant execute on function public.update_my_publication_draft_v1(
  uuid,bigint,uuid,text,text,text,jsonb,uuid[]
) to authenticated;
grant execute on function public.delete_my_publication_draft_v1(uuid,bigint,uuid)
  to authenticated;

-- Extend the canonical Stream cleanup core's purpose union. The disposable
-- proof uses a deliberately tiny integer-returning stub, so this guarded DDL
-- leaves that stub intact while replacing the production table-returning core.
do $cleanup_extension$
declare
  v_result text;
begin
  select pg_catalog.pg_get_function_result(p.oid) into v_result
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private'
    and p.proname = 'cleanup_stale_stream_video_records_b1_core'
    and pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_limit integer';

  if v_result is distinct from 'integer' then
    execute $cleanup_ddl$
create or replace function private.cleanup_stale_stream_video_records_b1_core(
  p_limit integer default 50
)
returns table(
  id uuid,
  cloudflare_uid text,
  purpose text,
  delete_attempts integer,
  operation text,
  failure_exhausts boolean
)
language plpgsql
security definer
set search_path = ''
as $cleanup_function$
declare
  v_claim record;
  v_reaper record;
begin
  with abandoned as (
    select asset.id
    from public.video_assets asset
    where asset.lifecycle_contract_version = 1
      and asset.provider = 'cloudflare_stream'
      and asset.purpose = 'creator_premium_video'
      and asset.status in ('pending','uploading','processing','ready','failed')
      and asset.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
      and not exists (
        select 1 from public.video_asset_links link where link.asset_id = asset.id
      )
    order by asset.created_at,asset.id
    for update of asset skip locked
    limit greatest(1,least(coalesce(p_limit,50),100))
  )
  update public.video_assets asset
  set status = 'delete_pending',
      hls_url = null,
      dash_url = null,
      thumbnail_url = null,
      error_code = 'creator_premium_video_abandoned',
      error_message = null,
      delete_attempts = 0,
      post_delete_verification_attempts = 0,
      next_cleanup_attempt_at = coalesce(
        asset.next_cleanup_attempt_at,pg_catalog.clock_timestamp()
      ),
      updated_at = pg_catalog.clock_timestamp()
  from abandoned
  where asset.id = abandoned.id;

  for v_reaper in
    with expired_final_claim as (
      select asset.id,asset.status,asset.delete_attempts
      from public.video_assets asset
      where asset.lifecycle_contract_version = 1
        and asset.provider = 'cloudflare_stream'
        and asset.purpose in (
          'feed_video','business_library','creator_premium_video',
          'publication_draft_video'
        )
        and (
          (
            asset.status = 'delete_pending'
            and asset.provider_absence_verified_at is null
            and asset.delete_attempts >= 12
            and asset.next_cleanup_attempt_at is not null
            and asset.next_cleanup_attempt_at <= pg_catalog.clock_timestamp()
          )
          or (
            asset.status = 'delete_pending'
            and asset.provider_absence_verified_at is not null
            and asset.delete_attempts >= 13
            and asset.provider_absence_recheck_after is not null
            and asset.provider_absence_recheck_after <= pg_catalog.clock_timestamp()
          )
          or (
            asset.status = 'deleted'
            and asset.post_delete_verification_attempts >= 3
            and asset.provider_absence_recheck_after is not null
            and asset.provider_absence_recheck_after <= pg_catalog.clock_timestamp()
          )
        )
        and not exists (
          select 1 from public.video_asset_links link where link.asset_id = asset.id
        )
      order by coalesce(
        asset.provider_absence_recheck_after,
        asset.next_cleanup_attempt_at,
        asset.updated_at
      ),asset.id
      for update of asset skip locked
      limit greatest(1,least(coalesce(p_limit,50),100))
    )
    update public.video_assets asset
    set error_code = case when expired_final_claim.status = 'deleted'
          then 'stream_post_delete_verification_exhausted'
          else 'stream_cleanup_attempts_exhausted' end,
        error_message = null,
        next_cleanup_attempt_at = null,
        provider_absence_recheck_after = null,
        updated_at = pg_catalog.clock_timestamp()
    from expired_final_claim
    where asset.id = expired_final_claim.id
    returning asset.id as reaped_id,
      asset.delete_attempts as reaped_attempt,
      expired_final_claim.status as reaped_status
  loop
    perform private.record_media_lifecycle_audit_v1(
      v_reaper.reaped_id,'video_asset','cloudflare_stream',
      case when v_reaper.reaped_status = 'deleted'
        then 'post_delete_verification_exhausted' else 'cleanup_exhausted' end,
      v_reaper.reaped_attempt,'claim_lease_expired',null,'failed'
    );
  end loop;

  for v_claim in
    with claimed as (
      select asset.id,asset.status,asset.provider_absence_verified_at
      from public.video_assets asset
      where asset.lifecycle_contract_version = 1
        and asset.provider = 'cloudflare_stream'
        and asset.purpose in (
          'feed_video','business_library','creator_premium_video',
          'publication_draft_video'
        )
        and (
          (
            asset.status = 'delete_pending'
            and (
              (
                asset.provider_absence_verified_at is null
                and asset.delete_attempts < 12
                and coalesce(asset.next_cleanup_attempt_at,pg_catalog.clock_timestamp())
                    <= pg_catalog.clock_timestamp()
                and coalesce(asset.upload_expires_at,'-infinity'::timestamptz)
                    <= pg_catalog.clock_timestamp()
              )
              or (
                asset.provider_absence_verified_at is not null
                and asset.delete_attempts < 13
                and asset.provider_absence_recheck_after is not null
                and asset.provider_absence_recheck_after <= pg_catalog.clock_timestamp()
              )
            )
          )
          or (
            asset.status = 'deleted'
            and asset.post_delete_verification_attempts < 3
            and asset.provider_absence_verified_at is not null
            and asset.provider_absence_recheck_after is not null
            and asset.provider_absence_recheck_after <= pg_catalog.clock_timestamp()
          )
        )
        and not exists (
          select 1 from public.video_asset_links link where link.asset_id = asset.id
        )
      order by coalesce(
        asset.provider_absence_recheck_after,
        asset.next_cleanup_attempt_at,
        asset.created_at
      ),asset.id
      for update of asset skip locked
      limit greatest(1,least(coalesce(p_limit,50),100))
    )
    update public.video_assets asset
    set delete_attempts = asset.delete_attempts + 1,
        post_delete_verification_attempts = case when claimed.status = 'deleted'
          then asset.post_delete_verification_attempts + 1
          else asset.post_delete_verification_attempts end,
        next_cleanup_attempt_at = case when claimed.status = 'delete_pending'
          then pg_catalog.clock_timestamp() + pg_catalog.make_interval(
            secs => least(
              21600,30 * pg_catalog.power(2,least(asset.delete_attempts,9))::integer
            )
          )
          else asset.next_cleanup_attempt_at end,
        provider_absence_recheck_after = case
          when claimed.status = 'deleted'
            then pg_catalog.clock_timestamp() + interval '15 minutes'
          when claimed.status = 'delete_pending'
            and claimed.provider_absence_verified_at is not null
            then pg_catalog.clock_timestamp() + pg_catalog.make_interval(
              secs => least(
                21600,30 * pg_catalog.power(2,least(asset.delete_attempts,9))::integer
              )
            )
          else asset.provider_absence_recheck_after end,
        updated_at = pg_catalog.clock_timestamp()
    from claimed
    where asset.id = claimed.id
      and not exists (
        select 1 from public.video_asset_links link where link.asset_id = asset.id
      )
    returning asset.id as claimed_id,
      asset.cloudflare_uid as claimed_provider_identity,
      asset.purpose as claimed_purpose,
      asset.delete_attempts as claimed_attempt,
      case when claimed.status = 'deleted'
          or claimed.provider_absence_verified_at is not null
        then 'verify_absence' else 'delete' end as claimed_operation,
      (
        (claimed.status = 'delete_pending' and asset.delete_attempts >= 12)
        or (claimed.status = 'deleted' and asset.post_delete_verification_attempts >= 3)
      ) as claimed_failure_exhausts
  loop
    perform private.record_media_lifecycle_audit_v1(
      v_claim.claimed_id,'video_asset','cloudflare_stream',
      case when v_claim.claimed_operation = 'delete'
        then 'delete_requested' else 'absence_check_requested' end,
      v_claim.claimed_attempt,'claim_acquired',null,'succeeded'
    );
    id := v_claim.claimed_id;
    cloudflare_uid := v_claim.claimed_provider_identity;
    purpose := v_claim.claimed_purpose;
    delete_attempts := v_claim.claimed_attempt;
    operation := v_claim.claimed_operation;
    failure_exhausts := v_claim.claimed_failure_exhausts;
    return next;
  end loop;
end;
$cleanup_function$;
$cleanup_ddl$;
  end if;
end;
$cleanup_extension$;

revoke all on function private.cleanup_stale_stream_video_records_b1_core(integer)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
