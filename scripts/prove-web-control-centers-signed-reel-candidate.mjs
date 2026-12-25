
import assert from 'node:assert/strict';

// Executed only inside the existing disposable C2 predecessor-chain proof.
// PostgreSQL is real. Default proof does not contact a provider, pg_net or cron.
// The explicitly requested provider proof additionally verifies one synthetic video.
export async function proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner,liveProvider=null}) {
  const draftCommandPrefix='54000000-0000-4000-8000-';
  let next=0,checks=0;
  const command=()=>draftCommandPrefix+String(++next).padStart(12,'0');
  const migration='supabase/migrations/20261221194946_web_control_centers_signed_reel_publication_candidate.sql';
  function extract(source,anchor,delimiter){
    const start=source.indexOf(anchor);assert.ok(start>=0,anchor);
    const tail=source.slice(start);
    const opening=tail.indexOf(delimiter);
    const end=tail.indexOf(delimiter,opening+delimiter.length)+delimiter.length;
    assert.ok(opening>=0&&end>opening);return tail.slice(0,tail.indexOf(';',end)+1);
  }
  sql("create table public.user_profiles(id uuid primary key references auth.users(id),is_private boolean not null);"+
    "create table public.follows(follower_id uuid,following_id uuid);"+
    "create table public.blocked_users(blocker_id uuid,blocked_id uuid);"+
    "create table private.admin_content_moderation_state(target_type text,target_id uuid,visibility text);"+
    "insert into public.user_profiles values('"+owner+"',false),('"+otherOwner+"',false);");
  sql(extract(read('supabase/migrations/20260930201351_algo6_l1_f0_signal_eligibility_foundation.sql'),
    'create or replace function private.video_can_view_owner(p_owner_id uuid)','$$'));
  sql(extract(read('supabase/migrations/20260911200240_superuser_a5_content_stories_chat_moderation.sql'),
    'create function private.admin_content_is_visible(p_target_type text,p_target_id uuid)','$$'));
  sql(read(migration));
  sql("update vault.decrypted_secrets set decrypted_secret='https://nelyonqaproof.supabase.co' where name='call_dispatch_project_url'");
  sql(read('supabase/migrations/20261221195114_web_control_centers_signed_reel_content_analysis.sql'));
  sql(read('supabase/migrations/20261221195604_web_control_centers_creator_read_compatibility.sql'));
  function newReel(actor,name,providerAsset=null) {
    if(providerAsset)sql("alter table private.publication_drafts alter column id set default '"+providerAsset.draftId+"'::uuid");
    const draft=JSON.parse(roleScalar('authenticated',"select public.create_my_publication_draft_v1('"+command()+"','reel','"+name+"','Sin musica','{}','{}'::uuid[])",actor));
    const asset=command();
    if(providerAsset) {
      sql('alter table private.publication_drafts alter column id set default gen_random_uuid()');
      assert.ok(draft.id===providerAsset.draftId && asset===providerAsset.assetId);
    }
    const size=providerAsset?.sizeBytes??1048576;
    const uid=providerAsset?.uid??'synthetic-'+asset;
    const duration=providerAsset?.durationSeconds??59;
    assert.ok(/^[0-9a-f-]{36}$/.test(draft.id)&&/^[a-zA-Z0-9_-]{1,128}$/.test(uid));
    assert.ok(Number.isFinite(duration)&&duration>0&&duration<=60&&Number.isSafeInteger(size)&&size>0&&size<=200000000);
    assert.match(scalar("select private.reserve_publication_draft_video_upload_v1('"+actor+"','"+draft.id+"','"+asset+"','video/mp4',"+size+",'draft.mp4',null,1)"),/created|reserved/);
    sql("update public.video_assets set cloudflare_uid='"+uid+"',status='ready',duration_seconds="+duration+",ready_at=clock_timestamp(),provider_status='ready',provider_metadata=provider_metadata||'{\"require_signed_urls\":true}'::jsonb where id='"+asset+"'");
    return {draft,asset,actor};
  }
  const due="(pg_catalog.clock_timestamp() at time zone 'UTC'+interval '1 day')::timestamp";
  const scheduleSql=(data)=>"select public.schedule_my_publication_draft_v1('"+data.draft.id+"',"+data.draft.revision+",'"+command()+"',"+due+",'UTC',null)";
  const schedule=(data)=>JSON.parse(roleScalar('authenticated',scheduleSql(data),data.actor));
  function claim(schedule) {
    sql("update private.publication_schedules set scheduled_for=clock_timestamp()-interval '1 minute',next_attempt_at=clock_timestamp()-interval '1 minute' where id='"+schedule.id+"'");
    const claims=JSON.parse(roleScalar('service_role',"select coalesce(jsonb_agg(x),'[]'::jsonb) from public.claim_publication_schedules_v1(10) x"));
    assert.equal(claims.length,1);assert.equal(claims[0].schedule_id,schedule.id);
    return claims[0];
  }
  const call=(method,fence,token=fence.claim_token,generation=fence.generation)=>
    "select public."+method+"('"+fence.schedule_id+"',"+generation+",'"+token+"')";
  const prepare=(c)=>JSON.parse(roleScalar('service_role',call('prepare_publication_schedule_v1',c)));
  const publish=(c)=>JSON.parse(roleScalar('service_role',call('publish_publication_schedule_v1',c)));

  assert.equal(roleScalar('authenticated','select public.get_my_publication_reel_schedule_capability_v1()',owner),'f');
  assert.equal(scalar("select publication_boundary_enabled::text from private.publication_reel_schedule_policy"),'false');
  async function withSupabaseServiceRole(action) {
    // The predecessor fixture intentionally has NOBYPASSRLS. Reproduce the
    // hosted Supabase service role attribute during Edge transport only.
    assert.equal(scalar("select rolbypassrls from pg_roles where rolname='service_role'"),'f');
    sql('alter role service_role bypassrls');
    try { return await action(); } finally { sql('alter role service_role nobypassrls'); }
  }
  const first=newReel(owner,'first',liveProvider?.asset??null);
  const list=(actor,kind,version)=>JSON.parse(roleScalar('authenticated',
    'select coalesce(jsonb_agg(item),\'[]\'::jsonb) from public.list_my_publication_'+kind+'_v'+version+'() item',actor));
  assert.deepEqual(list(owner,'drafts',1),[]);
  assert.deepEqual(list(owner,'drafts',2).map(item=>item.id),[first.draft.id]);
  assert.deepEqual(list(otherOwner,'drafts',2),[]);checks++;
  const uid=liveProvider?.asset.uid??'synthetic-'+first.asset;
  const sourceGuard=(id,sourceUid)=>"select set_config('request.jwt.claim.role','service_role',true);"+
    "select public.is_committed_signed_reel_source_v1('"+id+"','"+first.asset+"','"+sourceUid+"')";
  denied('service_role',sourceGuard(first.draft.id,uid),'signed_reel_source_not_committed');checks++;
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.beforeCommit({first,owner,otherOwner,roleScalar}));
  denied('authenticated',scheduleSql(first),'publication_reel_schedule_not_proven',owner);
  assert.equal(scalar("select count(*) from private.publication_schedules"),'0');checks++;

  // Apply the reviewed transition only to the isolated database. The proof
  // must exercise the same SQL that a future protected release will use.
  const activation=read('supabase/migrations/20261225053554_web_control_centers_signed_reel_activation.sql');
  const receiptDigest='49eb0f636196999fb0fef664b958d62f1a7df3e2e14ea7a29edbcbab8814c0b0';
  const policy='private.publication_reel_schedule_policy';
  const policyState=()=>scalar("select activation_state||':'||publication_boundary_enabled::text||':'||evidence_digest from "+policy);
  const disabled='not_proven:false:'+'0'.repeat(64);
  const enabled='proven:true:'+receiptDigest;
  const rejectActivation=reason=>{
    const result=sql(activation,true);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,new RegExp(reason));
    checks++;
  };
  assert.equal(policyState(),disabled);
  sql('alter function public.list_my_publication_drafts_v2(integer,timestamptz,uuid) rename to fixture_hidden_drafts_v2');
  rejectActivation('publication_reel_activation_dependencies_missing');
  sql('alter function public.fixture_hidden_drafts_v2(integer,timestamptz,uuid) rename to list_my_publication_drafts_v2');
  assert.equal(policyState(),disabled);
  sql("update "+policy+" set evidence_digest=repeat('b',64) where singleton");
  rejectActivation('publication_reel_activation_precondition_failed');
  assert.equal(policyState(),'not_proven:false:'+'b'.repeat(64));
  sql("update "+policy+" set evidence_digest=repeat('0',64) where singleton");
  sql(activation);
  assert.equal(policyState(),enabled);
  assert.equal(scalar("select relrowsecurity and relforcerowsecurity from pg_class where oid='"+policy+"'::regclass"),'t');
  // Test actual grants independently of schema visibility and RLS.
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(scalar("select has_table_privilege('"+role+"','"+policy+"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')"),'f');
    assert.equal(scalar("select has_function_privilege('"+role+"','private.require_publication_reel_schedule_policy_v1()','EXECUTE')"),'f');
    denied(role,"update "+policy+" set publication_boundary_enabled=false",'permission denied');
    checks++;
  }
  assert.equal(scalar("select count(*) from pg_class c cross join lateral aclexplode(c.relacl) acl where c.oid='"+policy+"'::regclass and acl.grantee=0"),'0');
  checks++;
  for(const change of ["evidence_digest=repeat('0',64)","evidence_digest=repeat('b',64)","publication_boundary_enabled=false","activation_state='not_proven'"]){
    denied('postgres',"update "+policy+" set "+change,'publication_reel_schedule_policy_signed_activation_check');
  }
  rejectActivation('publication_reel_activation_precondition_failed');
  assert.equal(policyState(),enabled);
  // The disabled state remains available for a future recovery operation.
  const disabledDuringRecovery=scalar("begin;select set_config('request.jwt.claim.sub','"+owner+"',true);update "+policy+" set activation_state='not_proven',publication_boundary_enabled=false,evidence_digest=repeat('0',64);"+
    "select public.get_my_publication_reel_schedule_capability_v1();rollback;");
  assert.equal(disabledDuringRecovery.split(/\r?\n/).at(-1),'f');
  assert.equal(policyState(),enabled);
  checks+=3;
  assert.equal(roleScalar('authenticated','select public.get_my_publication_reel_schedule_capability_v1()',owner),'t');
  denied('authenticated',scheduleSql(first),'publication_draft_not_found',otherOwner);checks++;
  const editCaption=caption=>JSON.parse(roleScalar('authenticated',"select public.update_my_publication_draft_v1('"+first.draft.id+"',"+first.draft.revision+",'"+command()+"','reel','"+caption+"','Sin musica','{}',array['"+first.asset+"'::uuid])",owner));
  first.draft=editCaption('');
  denied('authenticated',scheduleSql(first),'publication_schedule_input_invalid',owner);checks++;
  first.draft=editCaption('first');
  const s1=schedule(first),c1=claim(s1);
  assert.deepEqual(list(owner,'schedules',1),[]);
  assert.deepEqual(list(owner,'schedules',2).map(item=>item.id),[s1.id]);
  assert.deepEqual(list(otherOwner,'schedules',2),[]);checks++;
  assert.equal(prepare(c1).adapter_kind,'signed_reel_commit_v1');
  denied('service_role',call('publish_publication_schedule_v1',c1,command()),'publication_schedule_fence_invalid');
  denied('service_role',call('publish_publication_schedule_v1',c1,c1.claim_token,c1.generation+1),'publication_schedule_fence_invalid');
  const guessedPost=command();
  assert.equal(roleScalar('anon',"select public.get_published_reel_playback_v1('"+guessedPost+"') is null"),'t');
  const posted=publish(c1);
  assert.equal(posted.state,'published');
  const post=posted.post_id;
  assert.equal(scalar("select video_url from public.videos where id='"+post+"'"),'https://nelyonqaproof.supabase.co/functions/v1/get-published-reel-playback/'+post+'/manifest.m3u8');
  assert.equal(scalar("select count(*)||':'||min(entity_type)||':'||min(slot) from public.video_asset_links where asset_id='"+first.asset+"'"),'1:video_post:video');
  assert.equal(scalar("select visibility||':'||status||':'||coalesce(hls_url,'null') from public.video_assets where id='"+first.asset+"'"),'private:ready:null');
  assert.equal(scalar("select count(*) from private.publication_receipts where draft_id='"+first.draft.id+"'"),'1');
  assert.equal(scalar("select audio_status||':'||visual_status||':'||audio_source_asset_id||':'||visual_video_asset_id "+
    "from private.content_safety_scans where target_type='video' and target_id='"+post+"'"),'pending:pending:'+first.asset+':'+first.asset);
  assert.equal(scalar("select string_agg(kind,',' order by kind) from private.fixture_reconcile_calls where post_id='"+post+"'"),'semantic,visual');checks++;
  assert.equal(scalar("select private.committed_signed_reel_asset_v1('"+post+"')"),first.asset);
  const visible=JSON.parse(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"')"));
  assert.deepEqual(visible,{post_id:post,asset_id:first.asset,owner_id:owner});checks+=4;
  assert.equal(roleScalar('service_role',sourceGuard(post,uid)),'t');
  denied('authenticated',sourceGuard(post,uid),'permission denied',otherOwner);
  const wrongUid=uid.replace(/^./,character=>character==='0'?'1':'0');
  denied('service_role',sourceGuard(post,wrongUid),'video_analysis_source_unavailable');checks++;
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.afterCommit({post,first,roleScalar}));

  sql("update private.publication_schedules set claim_expires_at=clock_timestamp()-interval '1 second' where id='"+s1.id+"'");
  assert.deepEqual(publish(c1),posted);
  denied('service_role',call('publish_publication_schedule_v1',c1,command()),'publication_schedule_fence_invalid');
  assert.equal(scalar("select count(*) from public.videos"),'1');checks++;

  // Existing old clients must never receive a private profile's signed Reel via anon.
  sql("update public.user_profiles set is_private=true where id='"+owner+"'");
  assert.equal(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"') is null"),'t');
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",otherOwner),'t');
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.afterPrivate({post}));
  sql("insert into public.follows values('"+otherOwner+"','"+owner+"')");
  assert.equal(JSON.parse(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"')",otherOwner)).asset_id,first.asset);
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.afterFollow({post}));
  sql("insert into public.blocked_users values('"+owner+"','"+otherOwner+"')");
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",otherOwner),'t');
  assert.equal(roleScalar('authenticated','select public.get_my_publication_reel_schedule_capability_v1()',owner),'f');
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.afterBlock({post}));
  const privateDraft=newReel(owner,'private-owner');
  denied('authenticated',scheduleSql(privateDraft),'content_blocked',owner);
  sql("update public.user_profiles set is_private=false where id='"+owner+"'");checks+=3;

  // Safety moderation controls all future grant issuance.
  sql("insert into private.admin_content_moderation_state values('video','"+post+"','hidden')");
  assert.equal(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"') is null"),'t');
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",owner),'t');
  if(liveProvider) await withSupabaseServiceRole(()=>liveProvider.afterModeration({post}));
  sql("delete from private.admin_content_moderation_state where target_id='"+post+"'");checks++;

  const cancellable=newReel(owner,'cancelled'),s2=schedule(cancellable),c2=claim(s2);
  prepare(c2);
  const revision=scalar("select revision from private.publication_schedules where id='"+s2.id+"'");
  const cancelled=JSON.parse(roleScalar('authenticated',"select public.cancel_my_publication_schedule_v1('"+s2.id+"',"+revision+",'"+command()+"')",owner));
  assert.equal(cancelled.state,'cancelled');
  denied('service_role',call('publish_publication_schedule_v1',c2),'publication_schedule_fence_invalid');
  assert.equal(scalar("select count(*) from private.publication_receipts where draft_id='"+cancellable.draft.id+"'"),'0');
  assert.equal(scalar("select count(*) from public.video_asset_links where asset_id='"+cancellable.asset+"' and entity_type='publication_draft'"),'1');checks++;

  const privacyRace=newReel(owner,'privacy-race'),s3=schedule(privacyRace),c3=claim(s3);
  prepare(c3);
  sql("update public.user_profiles set is_private=true where id='"+owner+"'");
  denied('service_role',call('publish_publication_schedule_v1',c3),'content_blocked');
  sql("update public.user_profiles set is_private=false where id='"+owner+"'");
  assert.equal(scalar("select count(*) from private.publication_receipts where draft_id='"+privacyRace.draft.id+"'"),'0');
  roleScalar('service_role',"select public.fail_publication_schedule_v1('"+s3.id+"',"+c3.generation+",'"+c3.claim_token+"','content_blocked',false)");checks++;

  const blocked=newReel(owner,'blocked-post'),s4=schedule(blocked),c4=claim(s4);
  prepare(c4);
  sql("create function private.proof_hide_new_video() returns trigger language plpgsql as $$"+
    "begin if new.caption='blocked-post' then insert into private.admin_content_moderation_state values('video',new.id,'hidden'); end if;return new;end;$$;"+
    "create trigger proof_hide_new_video after insert on public.videos for each row execute function private.proof_hide_new_video()");
  denied('service_role',call('publish_publication_schedule_v1',c4),'content_blocked');
  assert.equal(scalar("select count(*) from public.videos where caption='blocked-post'"),'0');
  assert.equal(scalar("select count(*) from private.publication_receipts where draft_id='"+blocked.draft.id+"'"),'0');
  assert.equal(scalar("select count(*) from public.video_asset_links where asset_id='"+blocked.asset+"' and entity_type='publication_draft'"),'1');checks++;

  assert.equal(scalar("select has_function_privilege('service_role','public.begin_publication_schedule_stream_operation_v1(uuid,bigint,uuid)','execute')"),'f');
  assert.equal(scalar("select count(*) from private.publication_schedule_stream_operations"),'0');
  assert.equal(scalar("select count(*) from public.videos"),'1');
  assert.equal(scalar('select count(*) from private.content_safety_scans'),'1');
  assert.equal(scalar('select count(*) from private.fixture_reconcile_calls'),'2');checks++;
  // Verify the existing image core still schedules and publishes after this successor.
  const image='30000000-0000-4000-8000-000000000001';
  sql("update public.media_assets set size_bytes=123,etag=repeat('a',32) where id='"+image+"'");
  sql("update private.publication_schedule_policy set public_bucket='public',public_base_url='https://media.example',object_environment='development'");
  const imageDraft=JSON.parse(roleScalar('authenticated',"select public.create_my_publication_draft_v1('"+command()+"','photo','photo','Sin musica','{}',array['"+image+"'::uuid])",owner));
  const imageSchedule=schedule({draft:imageDraft,actor:owner});
  assert.deepEqual(list(owner,'schedules',1).map(item=>item.id),[imageSchedule.id]);
  const creatorSchedules=list(owner,'schedules',2);
  assert.ok(creatorSchedules.some(item=>item.id===s1.id));
  assert.ok(creatorSchedules.some(item=>item.id===imageSchedule.id));checks++;
  const imageClaim=claim(imageSchedule);
  const imagePrepared=prepare(imageClaim);
  assert.equal(imagePrepared.adapter_kind,undefined);
  assert.equal(imagePrepared.items.length,1);
  sql("update public.media_assets target set status='ready',etag=source.etag,ready_at=clock_timestamp() from "+
    "private.publication_schedule_materializations item join public.media_assets source on item.source_asset_id=source.id "+
    "where item.schedule_id='"+imageClaim.schedule_id+"' and item.generation="+imageClaim.generation+" and item.position=0 and target.id=item.target_asset_id");
  roleScalar('service_role',"select public.confirm_publication_schedule_item_v1('"+imageClaim.schedule_id+"',"+imageClaim.generation+",'"+imageClaim.claim_token+"',0,123,repeat('a',32),repeat('b',64),repeat('b',64))");
  const imagePublished=publish(imageClaim);
  assert.equal(imagePublished.state,'published');
  assert.equal(scalar("select count(*) from private.publication_receipts where draft_id='"+imageDraft.id+"' and kind='photo'"),'1');
  assert.equal(scalar("select count(*) from public.videos"),'2');checks++;
  return checks;
}
