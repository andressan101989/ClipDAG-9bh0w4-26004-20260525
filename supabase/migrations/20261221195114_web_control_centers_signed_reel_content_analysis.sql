-- Candidate-only extension of the existing moderation and semantic source authorities.
-- Legacy public, Premium and Story branches retain their current logic. No provider visibility mutation.

create or replace function private.content_safety_audio_source_b1_core(
  p_target_type text,
  p_target_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_asset public.video_assets;
  v_media public.media_assets;
  v_shared uuid;
  v_source jsonb;
  v_content private.creator_premium_contents;
begin
  if p_target_type = 'creator_premium' then
    select * into v_content
    from private.creator_premium_contents
    where id = p_target_id;
    if not found then
      return pg_catalog.jsonb_build_object(
        'kind','not_configured','reason','creator_premium_content_not_found'
      );
    end if;
    if v_content.content_kind = 'image' then
      return pg_catalog.jsonb_build_object('kind','not_applicable','reason','canonical_image');
    end if;
    select asset.* into v_asset
    from public.video_asset_links link
    join public.video_assets asset on asset.id = link.asset_id
    where link.entity_type = 'creator_premium_content'
      and link.entity_id = v_content.id
      and link.slot = 'original'
      and link."position" = 0
      and link.owner_id = v_content.creator_id
      and asset.owner_id = v_content.creator_id
      and asset.purpose = 'creator_premium_video'
    order by link.created_at, link.id
    limit 1;
    if found
       and v_asset.provider = 'cloudflare_stream'
       and v_asset.status = 'ready'
       and v_asset.deleted_at is null
       and v_asset.visibility = 'private'
       and nullif(pg_catalog.btrim(v_asset.cloudflare_uid),'') is not null
       and v_asset.mime_type in ('video/mp4','video/quicktime','video/webm')
       and v_asset.duration_seconds > 0
       and v_asset.duration_seconds <= 180
       and v_asset.provider_metadata -> 'require_signed_urls' = 'true'::jsonb
       and v_asset.hls_url is null
       and v_asset.dash_url is null
       and v_asset.thumbnail_url is null then
      return pg_catalog.jsonb_build_object(
        'kind','eligible','source_asset_id',v_asset.id,
        'cloudflare_uid',v_asset.cloudflare_uid,
        'duration_seconds',v_asset.duration_seconds,
        'provider',v_asset.provider,
        'model','@cf/openai/whisper-large-v3-turbo'
      );
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','creator_premium_private_audio_source_unavailable'
    );
  elsif p_target_type = 'video' then
    select asset.* into v_asset
    from public.video_asset_links link
    join public.video_assets asset on asset.id = link.asset_id
    where link.entity_type = 'video_post'
      and link.entity_id = p_target_id
      and link.slot = 'video'
      and link."position" = 0
    order by link.created_at, link.id
    limit 1;
    if found
       and v_asset.provider = 'cloudflare_stream'
       and v_asset.status = 'ready'
       and v_asset.deleted_at is null
       and nullif(pg_catalog.btrim(v_asset.cloudflare_uid),'') is not null
       and v_asset.mime_type like 'video/%'
       and v_asset.duration_seconds > 0
       and v_asset.duration_seconds <= 60
       and ((v_asset.visibility = 'public' and v_asset.purpose is distinct from 'publication_draft_video')
         or private.committed_signed_reel_asset_v1(p_target_id)=v_asset.id) then
      return pg_catalog.jsonb_build_object(
        'kind','eligible','source_asset_id',v_asset.id,
        'cloudflare_uid',v_asset.cloudflare_uid,
        'duration_seconds',v_asset.duration_seconds,
        'provider',v_asset.provider,
        'model','@cf/openai/whisper-large-v3-turbo'
      );
    end if;
    select asset.* into v_media
    from public.media_asset_links link
    join public.media_assets asset on asset.id = link.asset_id
    where link.entity_type = 'video_post'
      and link.entity_id = p_target_id
      and link.slot = 'media'
      and link."position" = 0
    order by link.created_at, link.id
    limit 1;
    if found
       and v_media.status = 'ready'
       and v_media.deleted_at is null
       and v_media.media_kind = 'image'
       and v_media.mime_type like 'image/%' then
      return pg_catalog.jsonb_build_object('kind','not_applicable','reason','canonical_image');
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','canonical_audio_source_unavailable'
    );
  elsif p_target_type = 'story' then
    select story.shared_video_id into v_shared
    from public.stories story
    where story.id = p_target_id;
    if not found then
      return pg_catalog.jsonb_build_object(
        'kind','not_configured','reason','canonical_audio_source_unavailable'
      );
    end if;
    if v_shared is not null then
      v_source := private.content_safety_audio_source('video',v_shared);
      return v_source || pg_catalog.jsonb_build_object(
        'kind',case v_source ->> 'kind'
          when 'eligible' then 'shared_video'
          when 'not_applicable' then 'not_applicable'
          else 'not_configured'
        end,
        'shared_video_id',v_shared
      );
    end if;
    select asset.* into v_media
    from public.media_asset_links link
    join public.media_assets asset on asset.id = link.asset_id
    where link.entity_type = 'story'
      and link.entity_id = p_target_id
      and link.slot = 'media'
      and link."position" = 0
    order by link.created_at, link.id
    limit 1;
    if found
       and v_media.status = 'ready'
       and v_media.deleted_at is null
       and v_media.media_kind = 'image'
       and v_media.mime_type like 'image/%' then
      return pg_catalog.jsonb_build_object('kind','not_applicable','reason','canonical_image');
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','canonical_audio_source_unavailable'
    );
  end if;
  return pg_catalog.jsonb_build_object('kind','not_applicable','reason','text_only_target');
end;
$$;

create or replace function private.content_safety_visual_source_b1_core(
  p_target_type text,
  p_target_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_video public.video_assets;
  v_media public.media_assets;
  v_shared uuid;
  v_source jsonb;
  v_has_link boolean := false;
  v_content private.creator_premium_contents;
begin
  if p_target_type = 'creator_premium' then
    select * into v_content
    from private.creator_premium_contents
    where id = p_target_id;
    if not found then
      return pg_catalog.jsonb_build_object(
        'kind','not_configured','reason','creator_premium_content_not_found'
      );
    end if;
    if v_content.content_kind = 'image' then
      select asset.* into v_media
      from public.media_asset_links link
      join public.media_assets asset on asset.id = link.asset_id
      where link.entity_type = 'creator_premium_content'
        and link.entity_id = v_content.id
        and link.slot = 'original'
        and link."position" = 0
        and asset.owner_id = v_content.creator_id
        and asset.purpose = 'creator_premium_original_image'
      order by link.created_at, link.id
      limit 1;
      if found
         and v_media.provider = 'r2'
         and v_media.status = 'ready'
         and v_media.deleted_at is null
         and v_media.visibility = 'private'
         and v_media.public_url is null
         and v_media.media_kind = 'image'
         and v_media.mime_type in ('image/jpeg','image/png','image/webp')
         and nullif(pg_catalog.btrim(v_media.bucket_name),'') is not null
         and nullif(pg_catalog.btrim(v_media.object_key),'') is not null
         and v_media.size_bytes > 0
         and v_media.size_bytes <= 25000000 then
        return pg_catalog.jsonb_build_object(
          'kind','eligible_image','media_asset_id',v_media.id,
          'bucket_name',v_media.bucket_name,'object_key',v_media.object_key,
          'mime_type',v_media.mime_type,'size_bytes',v_media.size_bytes
        );
      end if;
    elsif v_content.content_kind = 'video' then
      select asset.* into v_video
      from public.video_asset_links link
      join public.video_assets asset on asset.id = link.asset_id
      where link.entity_type = 'creator_premium_content'
        and link.entity_id = v_content.id
        and link.slot = 'original'
        and link."position" = 0
        and link.owner_id = v_content.creator_id
        and asset.owner_id = v_content.creator_id
        and asset.purpose = 'creator_premium_video'
      order by link.created_at, link.id
      limit 1;
      if found
         and v_video.provider = 'cloudflare_stream'
         and v_video.status = 'ready'
         and v_video.deleted_at is null
         and v_video.visibility = 'private'
         and v_video.provider_metadata -> 'require_signed_urls' = 'true'::jsonb
         and nullif(pg_catalog.btrim(v_video.cloudflare_uid),'') is not null
         and v_video.mime_type in ('video/mp4','video/quicktime','video/webm')
         and v_video.duration_seconds > 0
         and v_video.duration_seconds <= 180
         and v_video.hls_url is null
         and v_video.dash_url is null
         and v_video.thumbnail_url is null then
        return pg_catalog.jsonb_build_object(
          'kind','eligible_stream_video','video_asset_id',v_video.id,
          'cloudflare_uid',v_video.cloudflare_uid,
          'duration_seconds',v_video.duration_seconds,'mime_type',v_video.mime_type
        );
      end if;
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','creator_premium_private_visual_source_unavailable'
    );
  elsif p_target_type = 'video' then
    select asset.* into v_video
    from public.video_asset_links link
    join public.video_assets asset on asset.id = link.asset_id
    where link.entity_type = 'video_post'
      and link.entity_id = p_target_id
      and link.slot = 'video'
      and link."position" = 0
    order by link.created_at, link.id
    limit 1;
    if found then
      v_has_link := true;
      if v_video.provider = 'cloudflare_stream'
         and v_video.status = 'ready'
         and v_video.deleted_at is null
         and ((v_video.visibility = 'public' and v_video.purpose is distinct from 'publication_draft_video')
           or private.committed_signed_reel_asset_v1(p_target_id)=v_video.id)
         and nullif(pg_catalog.btrim(v_video.cloudflare_uid),'') is not null
         and v_video.mime_type like 'video/%'
         and v_video.duration_seconds > 0
         and v_video.duration_seconds <= 60 then
        return pg_catalog.jsonb_build_object(
          'kind','eligible_stream_video','video_asset_id',v_video.id,
          'cloudflare_uid',v_video.cloudflare_uid,
          'duration_seconds',v_video.duration_seconds,'mime_type',v_video.mime_type
        );
      end if;
    end if;
    select asset.* into v_media
    from public.media_asset_links link
    join public.media_assets asset on asset.id = link.asset_id
    where link.entity_type = 'video_post'
      and link.entity_id = p_target_id
      and link.slot = 'media'
      and link."position" = 0
    order by link.created_at, link.id
    limit 1;
    if found then
      v_has_link := true;
      if v_media.provider = 'r2'
         and v_media.status = 'ready'
         and v_media.deleted_at is null
         and v_media.visibility = 'public'
         and v_media.media_kind = 'image'
         and v_media.mime_type in ('image/jpeg','image/png','image/webp')
         and nullif(pg_catalog.btrim(v_media.bucket_name),'') is not null
         and nullif(pg_catalog.btrim(v_media.object_key),'') is not null
         and v_media.size_bytes > 0
         and v_media.size_bytes <= 10485760 then
        return pg_catalog.jsonb_build_object(
          'kind','eligible_image','media_asset_id',v_media.id,
          'bucket_name',v_media.bucket_name,'object_key',v_media.object_key,
          'mime_type',v_media.mime_type,'size_bytes',v_media.size_bytes
        );
      end if;
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','canonical_visual_source_unavailable'
    );
  elsif p_target_type = 'story' then
    select story.shared_video_id into v_shared
    from public.stories story
    where story.id = p_target_id;
    if not found then
      return pg_catalog.jsonb_build_object(
        'kind','not_configured','reason','canonical_visual_source_unavailable'
      );
    end if;
    if v_shared is not null then
      v_source := private.content_safety_visual_source('video',v_shared);
      return v_source || pg_catalog.jsonb_build_object(
        'kind',case v_source ->> 'kind'
          when 'eligible_image' then 'shared_image'
          when 'eligible_stream_video' then 'shared_stream_video'
          else v_source ->> 'kind'
        end,
        'shared_video_id',v_shared
      );
    end if;
    return pg_catalog.jsonb_build_object(
      'kind','not_configured','reason','canonical_visual_source_unavailable'
    );
  end if;
  return pg_catalog.jsonb_build_object(
    'kind','not_applicable','reason','text_only_or_private_target'
  );
end;
$$;

create or replace function private.claim_content_safety_audio_scans_b1_core(
  p_limit integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_result jsonb := '[]'::jsonb;
begin
  if p_limit < 1 or p_limit > 1 then
    raise exception using errcode = '22023', message = 'invalid_audio_claim_limit';
  end if;
  for v_row in
    select
      scan.id,scan.target_type,scan.target_id,scan.content_fingerprint,
      scan.audio_source_asset_id,scan.audio_attempt_count,
      asset.cloudflare_uid,asset.duration_seconds,
      (scan.target_type = 'video' and asset.visibility = 'private') as signed_reel
    from private.content_safety_scans scan
    join public.video_assets asset on asset.id = scan.audio_source_asset_id
    where scan.target_type in ('video','creator_premium')
      and scan.audio_status = 'pending'
      and scan.audio_attempt_count < 5
      and scan.audio_available_at <= pg_catalog.clock_timestamp()
      and (
        scan.audio_started_at is null
        or scan.audio_started_at < pg_catalog.clock_timestamp() - interval '10 minutes'
      )
      and asset.provider = 'cloudflare_stream'
      and asset.status = 'ready'
      and asset.deleted_at is null
      and asset.mime_type like 'video/%'
      and asset.duration_seconds > 0
      and asset.duration_seconds <= case
        when scan.target_type = 'creator_premium' then 180
        else 60
      end
      and nullif(pg_catalog.btrim(asset.cloudflare_uid),'') is not null
      and (
        (scan.target_type = 'video' and ((asset.visibility = 'public' and asset.purpose is distinct from 'publication_draft_video')
          or private.committed_signed_reel_asset_v1(scan.target_id)=asset.id))
        or (
          scan.target_type = 'creator_premium'
          and asset.visibility = 'private'
          and asset.purpose = 'creator_premium_video'
          and asset.provider_metadata -> 'require_signed_urls' = 'true'::jsonb
          and asset.hls_url is null
          and asset.dash_url is null
          and asset.thumbnail_url is null
        )
      )
    order by scan.audio_available_at,scan.created_at,scan.id
    for update of scan skip locked
    limit p_limit
  loop
    update private.content_safety_scans
    set audio_attempt_count = audio_attempt_count + 1,
        audio_started_at = pg_catalog.clock_timestamp(),
        audio_last_error_code = null,
        updated_at = pg_catalog.clock_timestamp()
    where id = v_row.id;
    v_result := v_result || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'scan_id',v_row.id,'target_type',v_row.target_type,
        'target_id',v_row.target_id,'content_fingerprint',v_row.content_fingerprint,
        'source_asset_id',v_row.audio_source_asset_id,
        'cloudflare_uid',v_row.cloudflare_uid,
        'duration_seconds',v_row.duration_seconds,
        'attempt_count',v_row.audio_attempt_count + 1
      ) || case when v_row.signed_reel then pg_catalog.jsonb_build_object('signed_reel',true) else '{}'::jsonb end
    );
  end loop;
  return v_result;
end;
$$;

create or replace function private.claim_content_safety_visual_scans_for_prompts_b1_core(
  p_limit integer,
  p_prompt_versions text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_result jsonb := '[]'::jsonb;
begin
  if p_limit < 1 or p_limit > 1 then
    raise exception using
      errcode = '22023', message = 'invalid_visual_claim_limit';
  end if;
  if p_prompt_versions is null
     or pg_catalog.cardinality(p_prompt_versions)<1
     or pg_catalog.cardinality(p_prompt_versions)>2
     or exists(
       select 1 from pg_catalog.unnest(p_prompt_versions) prompt_version
       where prompt_version not in (
         'visual-safety-v1','creator-premium-visual-safety-p3-v1'
       )
     ) then
    raise exception using
      errcode = '22023', message = 'invalid_visual_worker_prompt_contract';
  end if;
  for v_row in
    select
      scan.id,scan.target_type,scan.target_id,scan.content_fingerprint,
      scan.visual_source_kind,scan.visual_video_asset_id,
      scan.visual_media_asset_id,scan.visual_prompt_version,
      scan.visual_attempt_count,scan.visual_provider_call_count,
      scan.visual_frame_cursor,scan.visual_partial_result,
      video.cloudflare_uid,video.duration_seconds,
      (scan.target_type='video' and video.visibility='private') as signed_reel,
      media.bucket_name,media.object_key,media.mime_type,media.size_bytes
    from private.content_safety_scans scan
    left join public.video_assets video
      on video.id = scan.visual_video_asset_id
    left join public.media_assets media
      on media.id = scan.visual_media_asset_id
    where scan.target_type in ('video','creator_premium')
      and (
        (scan.target_type = 'video'
          and scan.visual_prompt_version = 'visual-safety-v1'
          and scan.visual_prompt_version=any(p_prompt_versions))
        or
        (scan.target_type = 'creator_premium'
          and scan.visual_prompt_version=any(p_prompt_versions))
      )
      and scan.visual_status = 'pending'
      and scan.visual_analysis_id is null
      and scan.visual_attempt_count < 5
      and scan.visual_provider_call_count < 5
      and scan.visual_available_at <= pg_catalog.clock_timestamp()
      and (
        scan.visual_started_at is null
        or scan.visual_started_at <
          pg_catalog.clock_timestamp() - interval '10 minutes'
      )
      and scan.id = private.content_safety_visual_producer_scan_id(
        scan.visual_video_asset_id,
        scan.visual_media_asset_id,
        scan.visual_prompt_version
      )
      and private.content_safety_visual_analysis_id_for_asset(
        scan.visual_video_asset_id,
        scan.visual_media_asset_id,
        scan.visual_prompt_version
      ) is null
      and (
        (
          scan.visual_source_kind = 'eligible_stream_video'
          and video.provider = 'cloudflare_stream'
          and video.status = 'ready'
          and video.deleted_at is null
          and video.mime_type like 'video/%'
          and video.duration_seconds > 0
          and video.duration_seconds <= case
            when scan.target_type = 'creator_premium' then 180
            else 60
          end
          and nullif(pg_catalog.btrim(video.cloudflare_uid),'') is not null
          and (
            (scan.target_type = 'video' and ((video.visibility = 'public' and video.purpose is distinct from 'publication_draft_video')
              or private.committed_signed_reel_asset_v1(scan.target_id)=video.id))
            or (
              scan.target_type = 'creator_premium'
              and video.visibility = 'private'
              and video.purpose = 'creator_premium_video'
              and video.provider_metadata->'require_signed_urls' = 'true'::jsonb
              and video.hls_url is null
              and video.dash_url is null
              and video.thumbnail_url is null
            )
          )
        )
        or (
          scan.visual_source_kind = 'eligible_image'
          and media.provider = 'r2'
          and media.status = 'ready'
          and media.deleted_at is null
          and media.media_kind = 'image'
          and media.mime_type in ('image/jpeg','image/png','image/webp')
          and media.size_bytes > 0
          and media.size_bytes <= case
            when scan.target_type = 'creator_premium' then 25000000
            else 10485760
          end
          and nullif(pg_catalog.btrim(media.bucket_name),'') is not null
          and nullif(pg_catalog.btrim(media.object_key),'') is not null
          and (
            (scan.target_type = 'video' and media.visibility = 'public')
            or (
              scan.target_type = 'creator_premium'
              and media.visibility = 'private'
              and media.purpose = 'creator_premium_original_image'
              and media.public_url is null
            )
          )
        )
      )
    order by scan.visual_available_at,scan.created_at,scan.id
    for update of scan skip locked
    limit p_limit
  loop
    update private.content_safety_scans set
      visual_attempt_count = visual_attempt_count + 1,
      visual_started_at = pg_catalog.clock_timestamp(),
      visual_last_error_code = null,
      updated_at = pg_catalog.clock_timestamp()
    where id = v_row.id;
    v_result := v_result || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'scan_id',v_row.id,
        'target_type',v_row.target_type,
        'target_id',v_row.target_id,
        'content_fingerprint',v_row.content_fingerprint,
        'source_kind',v_row.visual_source_kind,
        'visual_prompt_version',v_row.visual_prompt_version,
        'video_asset_id',v_row.visual_video_asset_id,
        'media_asset_id',v_row.visual_media_asset_id,
        'cloudflare_uid',v_row.cloudflare_uid,
        'duration_seconds',v_row.duration_seconds,
        'bucket_name',v_row.bucket_name,
        'object_key',v_row.object_key,
        'mime_type',v_row.mime_type,
        'size_bytes',v_row.size_bytes,
        'frame_cursor',v_row.visual_frame_cursor,
        'partial_result',v_row.visual_partial_result,
        'attempt_count',v_row.visual_attempt_count + 1,
        'provider_call_count',v_row.visual_provider_call_count
      ) || case when v_row.signed_reel then pg_catalog.jsonb_build_object('signed_reel',true) else '{}'::jsonb end
    );
  end loop;
  return v_result;
end;
$$;

alter function private.content_safety_audio_source_b1_core(text,uuid) owner to postgres;
revoke all on function private.content_safety_audio_source_b1_core(text,uuid) from public,anon,authenticated,service_role;
alter function private.content_safety_visual_source_b1_core(text,uuid) owner to postgres;
revoke all on function private.content_safety_visual_source_b1_core(text,uuid) from public,anon,authenticated,service_role;
alter function private.claim_content_safety_audio_scans_b1_core(integer) owner to postgres;
revoke all on function private.claim_content_safety_audio_scans_b1_core(integer) from public,anon,authenticated,service_role;
alter function private.claim_content_safety_visual_scans_for_prompts_b1_core(integer,text[]) owner to postgres;
revoke all on function private.claim_content_safety_visual_scans_for_prompts_b1_core(integer,text[]) from public,anon,authenticated,service_role;

create function public.is_committed_signed_reel_source_v1(p_video_id uuid,p_asset_id uuid,p_cloudflare_uid text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_asset public.video_assets;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode='42501',message='content_safety_service_role_required';
  end if;
  select a.* into v_asset from public.video_assets a where a.id=p_asset_id
    and a.cloudflare_uid=p_cloudflare_uid and a.provider='cloudflare_stream'
    and a.status='ready' and a.deleted_at is null;
  if not found then raise exception using errcode='42501',message='video_analysis_source_unavailable';end if;
  if v_asset.purpose='publication_draft_video' then
    if private.committed_signed_reel_asset_v1(p_video_id) is distinct from p_asset_id then
      raise exception using errcode='42501',message='signed_reel_source_not_committed';
    end if;
    return true;
  end if;
  if v_asset.visibility is distinct from 'public' then
    raise exception using errcode='42501',message='video_analysis_source_unavailable';
  end if;
  return false;
end;
$$;
alter function public.is_committed_signed_reel_source_v1(uuid,uuid,text) owner to postgres;
revoke all on function public.is_committed_signed_reel_source_v1(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.is_committed_signed_reel_source_v1(uuid,uuid,text) to service_role;

-- Video insertion triggers run before the canonical source link exists.
-- Reconcile the exact completed post while still in the publication transaction.
create function private.reconcile_committed_signed_reel_analysis_v1(p_video_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare v_asset_id uuid;v_scan_id uuid;
begin
  v_asset_id:=private.committed_signed_reel_asset_v1(p_video_id);
  if v_asset_id is null then
    raise exception using errcode='23514',message='signed_reel_analysis_source_unavailable';
  end if;
  v_scan_id:=private.enqueue_content_safety_scan('video',p_video_id,'content_created');
  if v_scan_id is null then
    raise exception using errcode='23514',message='signed_reel_content_safety_scan_unavailable';
  end if;
  -- Respect the historical activation markers, and never reset existing work.
  if exists(select 1 from private.content_safety_audio_transcripts) then
    update private.content_safety_scans s set audio_status='pending',
      audio_provider='cloudflare_workers_ai',audio_model='@cf/openai/whisper-large-v3-turbo',
      audio_source_asset_id=v_asset_id,audio_available_at=pg_catalog.clock_timestamp(),audio_last_error_code=null
    where s.id=v_scan_id and s.target_type='video' and s.target_id=p_video_id
      and s.audio_status='not_configured' and s.audio_source_asset_id is null;
  end if;
  if exists(select 1 from private.content_safety_visual_analyses)
    and exists(select 1 from private.content_safety_scans s where s.id=v_scan_id and s.visual_status='not_configured') then
    if (select count(*) from private.content_safety_scans s where s.target_type='video' and s.target_id=p_video_id)<>1 then
      raise exception using errcode='23514',message='signed_reel_visual_scan_ambiguous';
    end if;
    perform public.refresh_content_safety_visual_eligibility(1,p_video_id);
  end if;
  perform private.sync_video_semantic_profile_v1(p_video_id);
end;
$$;
alter function private.reconcile_committed_signed_reel_analysis_v1(uuid) owner to postgres;
revoke all on function private.reconcile_committed_signed_reel_analysis_v1(uuid) from public,anon,authenticated,service_role;
