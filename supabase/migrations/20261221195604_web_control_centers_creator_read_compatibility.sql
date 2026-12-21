-- Keep the v1 lists compatible with released photo/carousel-only clients.
-- Creator Studio uses the same owner-scoped projections through v2, which
-- additionally includes Reel drafts and schedules. Neither list changes state.

create function private.list_my_publication_drafts_projection_v2(
  p_limit integer,
  p_cursor_updated_at timestamptz,
  p_cursor_id uuid,
  p_include_reels boolean
) returns setof jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_limit integer := greatest(1,least(coalesce(p_limit,20),50));
begin
  if v_actor is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  if (p_cursor_updated_at is null) <> (p_cursor_id is null) then
    raise exception using errcode='22023',message='publication_draft_cursor_invalid';
  end if;
  return query
  select private.publication_draft_json_v1(draft)
  from private.publication_drafts draft
  where draft.owner_id = v_actor and draft.state = 'draft'
    and (p_include_reels is true or draft.kind in ('photo','carousel'))
    and (p_cursor_updated_at is null or (draft.updated_at,draft.id)<(p_cursor_updated_at,p_cursor_id))
  order by draft.updated_at desc,draft.id desc
  limit v_limit;
end;
$function$;

create or replace function public.list_my_publication_drafts_v1(
  p_limit integer default 20, p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null
) returns setof jsonb
language sql stable security definer set search_path = ''
as $function$
  select * from private.list_my_publication_drafts_projection_v2(
    p_limit,p_cursor_updated_at,p_cursor_id,false
  );
$function$;

create function public.list_my_publication_drafts_v2(
  p_limit integer default 20, p_cursor_updated_at timestamptz default null,
  p_cursor_id uuid default null
) returns setof jsonb
language sql stable security definer set search_path = ''
as $function$
  select * from private.list_my_publication_drafts_projection_v2(
    p_limit,p_cursor_updated_at,p_cursor_id,true
  );
$function$;

create function private.list_my_publication_schedules_projection_v2(
  p_limit integer,
  p_before_created_at timestamptz,
  p_before_id uuid,
  p_include_reels boolean
) returns setof jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception using errcode='42501',message='publication_auth_required';
  end if;
  if (p_before_created_at is null) <> (p_before_id is null)
    or (p_before_created_at is not null and not pg_catalog.isfinite(p_before_created_at)) then
    raise exception using errcode='22023',message='publication_schedule_cursor_invalid';
  end if;
  return query
  select private.publication_schedule_json_v1(schedule)
  from private.publication_schedules schedule
  join private.publication_drafts draft on draft.id=schedule.draft_id and draft.owner_id=schedule.owner_id
  where schedule.owner_id=v_actor
    and (p_include_reels is true or draft.kind in ('photo','carousel'))
    and (p_before_created_at is null or (schedule.created_at,schedule.id)<(p_before_created_at,p_before_id))
  order by schedule.created_at desc,schedule.id desc
  limit greatest(1,least(coalesce(p_limit,20),50));
end;
$function$;

create or replace function public.list_my_publication_schedules_v1(
  p_limit integer default 20, p_before_created_at timestamptz default null,
  p_before_id uuid default null
) returns setof jsonb
language sql stable security definer set search_path = ''
as $function$
  select * from private.list_my_publication_schedules_projection_v2(
    p_limit,p_before_created_at,p_before_id,false
  );
$function$;

create function public.list_my_publication_schedules_v2(
  p_limit integer default 20, p_before_created_at timestamptz default null,
  p_before_id uuid default null
) returns setof jsonb
language sql stable security definer set search_path = ''
as $function$
  select * from private.list_my_publication_schedules_projection_v2(
    p_limit,p_before_created_at,p_before_id,true
  );
$function$;

alter function private.list_my_publication_drafts_projection_v2(integer,timestamptz,uuid,boolean) owner to postgres;
alter function private.list_my_publication_schedules_projection_v2(integer,timestamptz,uuid,boolean) owner to postgres;
alter function public.list_my_publication_drafts_v1(integer,timestamptz,uuid) owner to postgres;
alter function public.list_my_publication_drafts_v2(integer,timestamptz,uuid) owner to postgres;
alter function public.list_my_publication_schedules_v1(integer,timestamptz,uuid) owner to postgres;
alter function public.list_my_publication_schedules_v2(integer,timestamptz,uuid) owner to postgres;

revoke all on function private.list_my_publication_drafts_projection_v2(integer,timestamptz,uuid,boolean),
  private.list_my_publication_schedules_projection_v2(integer,timestamptz,uuid,boolean)
  from public,anon,authenticated,service_role;
revoke all on function public.list_my_publication_drafts_v1(integer,timestamptz,uuid),
  public.list_my_publication_drafts_v2(integer,timestamptz,uuid),
  public.list_my_publication_schedules_v1(integer,timestamptz,uuid),
  public.list_my_publication_schedules_v2(integer,timestamptz,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.list_my_publication_drafts_v1(integer,timestamptz,uuid),
  public.list_my_publication_drafts_v2(integer,timestamptz,uuid),
  public.list_my_publication_schedules_v1(integer,timestamptz,uuid),
  public.list_my_publication_schedules_v2(integer,timestamptz,uuid)
  to authenticated;
