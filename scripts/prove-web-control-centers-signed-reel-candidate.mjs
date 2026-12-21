
import assert from 'node:assert/strict';

// Executed only inside the existing disposable C2 predecessor-chain proof.
// Postgres is real; no provider, pg_net transport, or cron engine is contacted.
export function proveSignedReelCandidate({read,sql,scalar,roleScalar,denied,owner,otherOwner}) {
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
  // The real later Content Safety migration provides this hook. This DB-only
  // proof tests strict ordering and rollback, not provider classification.
  sql("create table private.signed_reel_proof_analysis(post_id uuid primary key);"+
    "create function private.reconcile_committed_signed_reel_analysis_v1(p_post_id uuid) returns void language plpgsql set search_path='' as $$"+
    "begin if private.committed_signed_reel_asset_v1(p_post_id) is null then raise exception 'uncommitted reel'; end if;"+
    "insert into private.signed_reel_proof_analysis values(p_post_id); end;$$;");
  function newReel(actor,name) {
    const draft=JSON.parse(roleScalar('authenticated',"select public.create_my_publication_draft_v1('"+command()+"','reel','"+name+"','Sin musica','{}','{}'::uuid[])",actor));
    const asset=command();
    assert.match(scalar("select private.reserve_publication_draft_video_upload_v1('"+actor+"','"+draft.id+"','"+asset+"','video/mp4',1048576,'draft.mp4',null,1)"),/created|reserved/);
    sql("update public.video_assets set cloudflare_uid='synthetic-"+asset+"',status='ready',duration_seconds=59,ready_at=clock_timestamp(),provider_status='ready',provider_metadata=provider_metadata||'{\"require_signed_urls\":true}'::jsonb where id='"+asset+"'");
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
  const first=newReel(owner,'first');
  denied('authenticated',scheduleSql(first),'publication_reel_schedule_not_proven',owner);
  assert.equal(scalar("select count(*) from private.publication_schedules"),'0');checks++;

  // SIMULATED test-only activation. No policy change is shipped or applied remotely.
  const fixedChecks=scalar("select string_agg(conname,',') from pg_catalog.pg_constraint where "+
    "conrelid='private.publication_reel_schedule_policy'::regclass and contype='c' and (pg_get_constraintdef(oid) like '%activation_state%' or pg_get_constraintdef(oid) like '%publication_boundary_enabled%') order by 1").split(',');
  assert.equal(fixedChecks.length,2);
  assert.ok(fixedChecks.every(name=>/^[a-z_]+$/.test(name)));
  sql("alter table private.publication_reel_schedule_policy "+fixedChecks.map(name=>"drop constraint "+name).join(',')+";"+
      "update private.publication_reel_schedule_policy set activation_state='proven',publication_boundary_enabled=true,evidence_digest=repeat('a',64)");
  assert.equal(roleScalar('authenticated','select public.get_my_publication_reel_schedule_capability_v1()',owner),'t');
  denied('authenticated',scheduleSql(first),'publication_draft_not_found',otherOwner);checks++;
  const editCaption=caption=>JSON.parse(roleScalar('authenticated',"select public.update_my_publication_draft_v1('"+first.draft.id+"',"+first.draft.revision+",'"+command()+"','reel','"+caption+"','Sin musica','{}',array['"+first.asset+"'::uuid])",owner));
  first.draft=editCaption('');
  denied('authenticated',scheduleSql(first),'publication_schedule_input_invalid',owner);checks++;
  first.draft=editCaption('first');
  const s1=schedule(first),c1=claim(s1);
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
  assert.equal(scalar("select count(*) from private.signed_reel_proof_analysis where post_id='"+post+"'"),'1');
  assert.equal(scalar("select private.committed_signed_reel_asset_v1('"+post+"')"),first.asset);
  const visible=JSON.parse(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"')"));
  assert.deepEqual(visible,{post_id:post,asset_id:first.asset,owner_id:owner});checks+=4;

  sql("update private.publication_schedules set claim_expires_at=clock_timestamp()-interval '1 second' where id='"+s1.id+"'");
  assert.deepEqual(publish(c1),posted);
  denied('service_role',call('publish_publication_schedule_v1',c1,command()),'publication_schedule_fence_invalid');
  assert.equal(scalar("select count(*) from public.videos"),'1');checks++;

  // Existing old clients must never receive a private profile's signed Reel via anon.
  sql("update public.user_profiles set is_private=true where id='"+owner+"'");
  assert.equal(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"') is null"),'t');
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",otherOwner),'t');
  sql("insert into public.follows values('"+otherOwner+"','"+owner+"')");
  assert.equal(JSON.parse(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"')",otherOwner)).asset_id,first.asset);
  sql("insert into public.blocked_users values('"+owner+"','"+otherOwner+"')");
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",otherOwner),'t');
  assert.equal(roleScalar('authenticated','select public.get_my_publication_reel_schedule_capability_v1()',owner),'f');
  const privateDraft=newReel(owner,'private-owner');
  denied('authenticated',scheduleSql(privateDraft),'content_blocked',owner);
  sql("update public.user_profiles set is_private=false where id='"+owner+"'");checks+=3;

  // Safety moderation controls all future grant issuance.
  sql("insert into private.admin_content_moderation_state values('video','"+post+"','hidden')");
  assert.equal(roleScalar('anon',"select public.get_published_reel_playback_v1('"+post+"') is null"),'t');
  assert.equal(roleScalar('authenticated',"select public.get_published_reel_playback_v1('"+post+"') is null",owner),'t');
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
  assert.equal(scalar("select count(*) from private.signed_reel_proof_analysis"),'1');checks++;
  // Verify the existing image core still schedules and publishes after this successor.
  const image='30000000-0000-4000-8000-000000000001';
  sql("update public.media_assets set size_bytes=123,etag=repeat('a',32) where id='"+image+"'");
  sql("update private.publication_schedule_policy set public_bucket='public',public_base_url='https://media.example',object_environment='development'");
  const imageDraft=JSON.parse(roleScalar('authenticated',"select public.create_my_publication_draft_v1('"+command()+"','photo','photo','Sin musica','{}',array['"+image+"'::uuid])",owner));
  const imageSchedule=schedule({draft:imageDraft,actor:owner});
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
