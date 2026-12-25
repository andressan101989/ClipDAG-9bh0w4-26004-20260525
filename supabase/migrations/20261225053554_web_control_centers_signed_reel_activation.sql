begin;

-- Signed Stream delivery proof for c6b53db1651d5a5a132605a5ae892fb1b4f47759.
-- The external release must install the matching Edge packages before this step.
-- Retain the private singleton, its ACL, forced RLS and the public-profile gate.
lock table private.publication_reel_schedule_policy in access exclusive mode;

do $guard$
begin
  if pg_catalog.to_regprocedure('public.get_published_reel_playback_v1(uuid)') is null
     or pg_catalog.to_regprocedure('public.is_committed_signed_reel_source_v1(uuid,uuid,text)') is null
     or pg_catalog.to_regprocedure('private.reconcile_committed_signed_reel_analysis_v1(uuid)') is null
     or pg_catalog.to_regprocedure('public.list_my_publication_drafts_v2(integer,timestamptz,uuid)') is null
     or pg_catalog.to_regprocedure('public.list_my_publication_schedules_v2(integer,timestamptz,uuid)') is null then
    raise exception using errcode='55000', message='publication_reel_activation_dependencies_missing';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_class
    where oid='private.publication_reel_schedule_policy'::regclass
      and relrowsecurity and relforcerowsecurity
  ) or exists (
    select 1 from private.publication_schedule_stream_operations where state<>'abandoned'
  ) or not exists (
    select 1 from private.publication_reel_schedule_policy
    where singleton and activation_state='not_proven' and not publication_boundary_enabled
      and capability='signed_post_authorization_v1' and adapter_version=1
      and evidence_digest=pg_catalog.repeat('0',64)
  ) then
    raise exception using errcode='55000', message='publication_reel_activation_precondition_failed';
  end if;
end;
$guard$;

alter table private.publication_reel_schedule_policy
  drop constraint publication_reel_schedule_policy_activation_state_check,
  drop constraint publication_reel_schedule_po_publication_boundary_enabled_check,
  add constraint publication_reel_schedule_policy_signed_activation_check check (
    (activation_state='not_proven' and not publication_boundary_enabled
      and evidence_digest=pg_catalog.repeat('0',64))
    or
    (activation_state='proven' and publication_boundary_enabled
      and evidence_digest='49eb0f636196999fb0fef664b958d62f1a7df3e2e14ea7a29edbcbab8814c0b0')
  );

update private.publication_reel_schedule_policy
set activation_state='proven', publication_boundary_enabled=true,
    evidence_digest='49eb0f636196999fb0fef664b958d62f1a7df3e2e14ea7a29edbcbab8814c0b0',
    reviewed_at=pg_catalog.clock_timestamp()
where singleton;

-- A failed policy read must roll back the entire transition.
select private.require_publication_reel_schedule_policy_v1();

commit;
