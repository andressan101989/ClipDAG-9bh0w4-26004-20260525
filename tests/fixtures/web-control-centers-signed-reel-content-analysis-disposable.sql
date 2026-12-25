-- Disposable-only contract fixture for the moderation successor.
-- The committed receipt/link predicate is represented by explicit fixture rows:
-- the real predicate is exercised separately by the signed publication proof.
create schema private;
create schema auth;
create role anon;
create role authenticated;
create role service_role;
create role supabase_admin;
grant usage on schema public,auth to service_role,authenticated,anon;
create table public.video_assets(
  id uuid primary key, owner_id uuid, provider text, status text, deleted_at timestamptz, visibility text,
  cloudflare_uid text, provider_metadata jsonb, purpose text, mime_type text, duration_seconds numeric,
  hls_url text, dash_url text, thumbnail_url text
);
create table public.media_assets(
  id uuid primary key,owner_id uuid,provider text,status text,deleted_at timestamptz,visibility text,
  purpose text,media_kind text,mime_type text,size_bytes bigint,bucket_name text,object_key text,public_url text
);
create table public.video_asset_links(id uuid default gen_random_uuid(),asset_id uuid,entity_type text,entity_id uuid,owner_id uuid,slot text,position integer,created_at timestamptz default now());
create table public.media_asset_links(like public.video_asset_links including defaults);
create table private.fixture_committed_reels(post_id uuid primary key,asset_id uuid);
create function private.committed_signed_reel_asset_v1(p_video_id uuid) returns uuid language sql stable set search_path='' as $$
 select asset_id from private.fixture_committed_reels where post_id=p_video_id
$$;
-- Shared analysis predecessors for both disposable proofs.
create function auth.role() returns text language sql stable as $$select current_setting('request.jwt.claim.role',true)$$;
create table public.stories(id uuid,shared_video_id uuid);
create table private.creator_premium_contents(id uuid,creator_id uuid,content_kind text);
create table private.content_safety_scans(
  id uuid primary key default gen_random_uuid(),target_type text,target_id uuid,content_fingerprint text default repeat('a',64),
  audio_source_asset_id uuid,audio_status text default 'not_configured',audio_attempt_count integer default 0,
  audio_available_at timestamptz default now(),audio_started_at timestamptz,audio_provider text,audio_model text,audio_last_error_code text,
  visual_source_kind text,visual_video_asset_id uuid,visual_media_asset_id uuid,visual_prompt_version text default 'visual-safety-v1',
  visual_status text default 'not_configured',visual_analysis_id uuid,visual_attempt_count integer default 0,visual_provider_call_count integer default 0,
  visual_available_at timestamptz default now(),visual_started_at timestamptz,visual_frame_cursor integer default 0,
  visual_partial_result jsonb,visual_last_error_code text,created_at timestamptz default now(),updated_at timestamptz default now()
);
create table private.content_safety_audio_transcripts(id uuid);
create table private.content_safety_visual_analyses(id uuid);
create table private.fixture_reconcile_calls(post_id uuid,kind text);
create function private.content_safety_visual_producer_scan_id(p_video uuid,p_media uuid,p_prompt text) returns uuid language sql stable set search_path='' as $$
 select id from private.content_safety_scans where visual_video_asset_id is not distinct from p_video and visual_media_asset_id is not distinct from p_media and visual_prompt_version=p_prompt limit 1
$$;
create function private.content_safety_visual_analysis_id_for_asset(uuid,uuid,text) returns uuid language sql stable as $$select null::uuid$$;
create function private.enqueue_content_safety_scan(p_type text,p_id uuid,p_reason text) returns uuid language sql set search_path='' as $$
 select id from private.content_safety_scans where target_type=p_type and target_id=p_id
$$;
create function public.refresh_content_safety_visual_eligibility(p_limit integer,p_id uuid) returns jsonb language plpgsql set search_path='' as $$
begin
  if p_limit<>1 then raise exception 'Fixture targeted visual reconcile';end if;
  insert into private.fixture_reconcile_calls values(p_id,'visual');
  update private.content_safety_scans set visual_status='pending',visual_source_kind='eligible_stream_video',visual_video_asset_id=private.committed_signed_reel_asset_v1(p_id) where target_id=p_id and target_type='video';
  return '{}'::jsonb;
end;$$;
create function private.sync_video_semantic_profile_v1(p_id uuid) returns jsonb language plpgsql set search_path='' as $$
begin
  insert into private.fixture_reconcile_calls values(p_id,'semantic');
  return '{}'::jsonb;
end;$$;
-- Fixture wrapper dispatches the same non-Story source branch as the actual
-- historical Story wrapper. The candidate replaces only the core.
create function private.content_safety_audio_source(p_type text,p_id uuid) returns jsonb language plpgsql stable set search_path='' as $$
begin return private.content_safety_audio_source_b1_core(p_type,p_id);end;$$;
create function private.content_safety_visual_source(p_type text,p_id uuid) returns jsonb language plpgsql stable set search_path='' as $$
begin return private.content_safety_visual_source_b1_core(p_type,p_id);end;$$;
