-- C1 disposable post-migration catalog/security assertions. The harness sets
-- request.jwt.claim.sub and creates test rows; this fixture performs no remote
-- access and no provider operation.
do $c1_security$
declare
  v_function regprocedure;
  v_config text[];
  v_acl aclitem[];
  v_security_definer boolean;
begin
  foreach v_function in array array[
    'public.create_my_publication_draft_v1(uuid,text,text,text,jsonb,uuid[])'::regprocedure,
    'public.get_my_publication_draft_v1(uuid)'::regprocedure,
    'public.list_my_publication_drafts_v1(integer,timestamptz,uuid)'::regprocedure,
    'public.update_my_publication_draft_v1(uuid,bigint,uuid,text,text,text,jsonb,uuid[])'::regprocedure,
    'public.delete_my_publication_draft_v1(uuid,bigint,uuid)'::regprocedure
  ] loop
    select p.proconfig,p.proacl,p.prosecdef
      into v_config,v_acl,v_security_definer
    from pg_catalog.pg_proc p where p.oid=v_function;
    if not v_security_definer then raise exception 'c1_owner_rpc_not_security_definer:%',v_function; end if;
    -- PostgreSQL catalog output differs by major version: an empty
    -- search_path is serialized as either search_path= or search_path="".
    if pg_catalog.cardinality(v_config)<>1
       or v_config[1] not in ('search_path=','search_path=""') then
      raise exception 'c1_owner_rpc_search_path_invalid:%:%',v_function,v_config;
    end if;
    if pg_catalog.has_function_privilege('anon',v_function,'EXECUTE')
       or pg_catalog.has_function_privilege('public',v_function,'EXECUTE')
       or pg_catalog.has_function_privilege('service_role',v_function,'EXECUTE')
       or not pg_catalog.has_function_privilege('authenticated',v_function,'EXECUTE') then
      raise exception 'c1_owner_rpc_acl_invalid:%:%',v_function,v_acl;
    end if;
  end loop;

  if not exists(
    select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_class r on r.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=r.relnamespace
    where n.nspname='public' and r.relname='video_assets'
      and c.conname='video_assets_purpose_check'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%publication_draft_video%'
  ) then raise exception 'c1_video_purpose_constraint_missing'; end if;

  if not exists(
    select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_class r on r.oid=c.conrelid
    join pg_catalog.pg_namespace n on n.oid=r.relnamespace
    where n.nspname='public' and r.relname='video_assets'
      and c.conname='video_assets_publication_draft_generation_check'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%publication_draft_video%'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%publication_draft_generation%'
  ) then raise exception 'c1_video_generation_constraint_missing'; end if;

  if pg_catalog.has_function_privilege(
       'authenticated',
       'public.reserve_publication_draft_video_upload_v1(uuid,uuid,uuid,text,bigint,text,uuid,integer)',
       'EXECUTE'
     )
     or pg_catalog.has_function_privilege(
       'anon',
       'public.reserve_publication_draft_video_upload_v1(uuid,uuid,uuid,text,bigint,text,uuid,integer)',
       'EXECUTE'
     )
     or not pg_catalog.has_function_privilege(
       'service_role',
       'public.reserve_publication_draft_video_upload_v1(uuid,uuid,uuid,text,bigint,text,uuid,integer)',
       'EXECUTE'
     ) then
    raise exception 'c1_video_reservation_wrapper_acl_invalid';
  end if;

  if pg_catalog.has_table_privilege('anon','private.publication_drafts','SELECT')
     or pg_catalog.has_table_privilege('authenticated','private.publication_drafts','SELECT')
     or pg_catalog.has_table_privilege('service_role','private.publication_drafts','SELECT') then
    raise exception 'c1_private_draft_table_acl_widened';
  end if;
end;
$c1_security$;
