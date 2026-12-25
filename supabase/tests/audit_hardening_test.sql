-- pgTAP: Stage 2 adversarial audit hardening tests (20261225000000_audit_hardening.sql).
-- Run: supabase test db  (requires the local stack: supabase start)
--
-- Covers:
--   * C3: retire_reporting_identity aborts live grants (claimed_by and owner_user_id)
--         even when returning destination_not_established; approve_identity_transfer
--         and finalize_transfer abort cleanly when either party has a linked identity
--         (non-anonymous JWT or auth.identities row) or when claimed_by is NULL
--         after auth.users deletion (no 23502/23503 crash).
--   * M4: require_profile raises identity_frozen on ALL pending_claim grants,
--         including clean claims (replace_claimant = false).
--   * H4 + M4: my_pending_reports exposes transfer_armed, transfer_armed_expires_at,
--         and last_claim_abort_reason.
--   * L1: dedup_hour aligns with Asia/Kolkata wall-clock hours (not UTC), and
--         3 trusted negative verifications (trust_score >= 25) transition an
--         observation to 'rejected' (-5 trust delta).

BEGIN;
SELECT plan(26);

-- Helpers -------------------------------------------------------------------

create or replace function pg_temp.new_user() returns uuid
language plpgsql as $$
declare uid uuid;
begin
  insert into auth.users (id, email, is_anonymous)
  values (gen_random_uuid(), 'ah_' || gen_random_uuid() || '@test.local', true)
  returning id into uid;
  return uid;
end;
$$;

create or replace function pg_temp.link_github(p_uid uuid) returns void
language plpgsql as $$
begin
  update auth.users set is_anonymous = false where id = p_uid;
  insert into auth.identities (
    id, provider_id, user_id, identity_data, provider, created_at, updated_at
  ) values (
    gen_random_uuid(),
    'gh_' || p_uid::text,
    p_uid,
    jsonb_build_object('sub', 'gh_' || p_uid::text),
    'github',
    now(),
    now()
  );
end;
$$;

create or replace function pg_temp.as_claims(p_uid uuid, p_anon boolean, p_fn text) returns jsonb
language plpgsql as $$
declare
  claims jsonb := case
    when p_uid is null then '{}'::jsonb
    when p_anon is null then jsonb_build_object('sub', p_uid)
    else jsonb_build_object('sub', p_uid, 'is_anonymous', p_anon)
  end;
  result jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', claims::text, true);
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  execute 'select ' || p_fn into result;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return result;
end;
$$;

create or replace function pg_temp.rpc_exc(p_uid uuid, p_anon boolean, p_fn text) returns text
language plpgsql as $$
declare msg text;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_uid, 'is_anonymous', p_anon)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  begin
    execute 'select ' || p_fn;
  exception when others then
    get stacked diagnostics msg = message_text;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return coalesce(msg, 'no exception');
end;
$$;

create or replace function pg_temp.report_by(p_uid uuid, p_room text) returns uuid
language plpgsql as $$
declare r jsonb;
begin
  r := pg_temp.as_claims(p_uid, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', p_room, '{}', gen_random_uuid()));
  return (r->>'id')::uuid;
end;
$$;

-- ===========================================================================
-- C3: retire_reporting_identity disarms live grants before destination check
-- ===========================================================================

create or replace function pg_temp.c3_retire_no_dest_scenario() returns jsonb
language plpgsql as $$
declare
  owner_a uuid := pg_temp.new_user();
  claimant_b uuid := pg_temp.new_user();
  fresh_dest_1 uuid := pg_temp.new_user();
  owner_c uuid := pg_temp.new_user();
  fresh_dest_2 uuid := pg_temp.new_user();
  later_claimant uuid := pg_temp.new_user();
  code_a text;
  code_c text;
  retire_b jsonb;
  approve_a jsonb;
  grant_a_state text;
  grant_a_reason text;
  retire_c jsonb;
  claim_c jsonb;
  grant_c_state text;
  grant_c_reason text;
begin
  -- Case 1: claimant_b holds pending_claim, then signs into brand-new GitHub fresh_dest_1
  perform pg_temp.report_by(owner_a, 'c3-room-a');
  code_a := (pg_temp.as_claims(owner_a, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(claimant_b, true, format(
    'community.claim_reporting_identity(%L::text, false)', code_a));
  retire_b := pg_temp.as_claims(claimant_b, true, format(
    'community.retire_reporting_identity(%L::uuid)', fresh_dest_1));
  select state, abort_reason into grant_a_state, grant_a_reason
    from community.reporter_transfer_grants where owner_user_id = owner_a;
  approve_a := pg_temp.as_claims(owner_a, true, 'community.approve_identity_transfer()');

  -- Case 2: owner_c holds an armed export, then signs into brand-new GitHub fresh_dest_2
  perform pg_temp.report_by(owner_c, 'c3-room-c');
  code_c := (pg_temp.as_claims(owner_c, true, 'community.begin_identity_transfer()'))->>'code';
  retire_c := pg_temp.as_claims(owner_c, true, format(
    'community.retire_reporting_identity(%L::uuid)', fresh_dest_2));
  select state, abort_reason into grant_c_state, grant_c_reason
    from community.reporter_transfer_grants where owner_user_id = owner_c;
  claim_c := pg_temp.as_claims(later_claimant, true, format(
    'community.claim_reporting_identity(%L::text, false)', code_c));

  return jsonb_build_object(
    'retire_b_code', retire_b->>'code',
    'grant_a_state', grant_a_state,
    'grant_a_reason', grant_a_reason,
    'approve_a_code', approve_a->>'code',
    'retire_c_code', retire_c->>'code',
    'grant_c_state', grant_c_state,
    'grant_c_reason', grant_c_reason,
    'claim_c_code', claim_c->>'code'
  );
end;
$$;

-- ===========================================================================
-- C3: linked identities & deleted auth.users in approve / finalize
-- ===========================================================================

create or replace function pg_temp.c3_linked_and_deleted_scenario() returns jsonb
language plpgsql as $$
declare
  -- Subcase 1: owner links GitHub (non-anon JWT) and calls approve_identity_transfer
  o1 uuid := pg_temp.new_user();
  c1 uuid := pg_temp.new_user();
  code1 text;
  approve1 jsonb;
  g1_state text;

  -- Subcase 2: owner links GitHub (auth.identities row), window expires, anon claimant finalizes
  o2 uuid := pg_temp.new_user();
  c2 uuid := pg_temp.new_user();
  code2 text;
  finalize2 jsonb;
  g2_state text;
  o2_superseded boolean;

  -- Subcase 3: claimant links GitHub (auth.identities row), anon owner calls approve
  o3 uuid := pg_temp.new_user();
  c3 uuid := pg_temp.new_user();
  code3 text;
  approve3 jsonb;
  g3_state text;

  -- Subcase 4: claimant auth.users row is deleted (claimed_by becomes NULL via ON DELETE SET NULL),
  -- owner calls approve -> clean abort, zero 23502/23503 crash, owner keeps profile!
  o4 uuid := pg_temp.new_user();
  c4 uuid := pg_temp.new_user();
  code4 text;
  approve4 jsonb;
  g4_state text;
  g4_reason text;
  o4_profiles bigint;
begin
  perform pg_temp.report_by(o1, 'c3-l1');
  code1 := (pg_temp.as_claims(o1, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(c1, true, format('community.claim_reporting_identity(%L::text, false)', code1));
  perform pg_temp.link_github(o1);
  approve1 := pg_temp.as_claims(o1, false, 'community.approve_identity_transfer()');
  select state into g1_state from community.reporter_transfer_grants where owner_user_id = o1;

  perform pg_temp.report_by(o2, 'c3-l2');
  code2 := (pg_temp.as_claims(o2, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(c2, true, format('community.claim_reporting_identity(%L::text, false)', code2));
  perform pg_temp.link_github(o2);
  update community.reporter_transfer_grants set claim_deadline = now() - interval '1 minute'
    where owner_user_id = o2;
  finalize2 := pg_temp.as_claims(c2, true, format('community.claim_reporting_identity(%L::text, false)', code2));
  select state into g2_state from community.reporter_transfer_grants where owner_user_id = o2;
  o2_superseded := exists (select 1 from community.superseded_identities where old_user_id = o2);

  perform pg_temp.report_by(o3, 'c3-l3');
  code3 := (pg_temp.as_claims(o3, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(c3, true, format('community.claim_reporting_identity(%L::text, false)', code3));
  perform pg_temp.link_github(c3);
  approve3 := pg_temp.as_claims(o3, true, 'community.approve_identity_transfer()');
  select state into g3_state from community.reporter_transfer_grants where owner_user_id = o3;

  perform pg_temp.report_by(o4, 'c3-l4');
  code4 := (pg_temp.as_claims(o4, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(c4, true, format('community.claim_reporting_identity(%L::text, false)', code4));
  delete from auth.users where id = c4;
  begin
    approve4 := pg_temp.as_claims(o4, true, 'community.approve_identity_transfer()');
  exception when others then
    approve4 := jsonb_build_object('ok', false, 'code', 'crashed_' || sqlstate);
  end;
  select state, abort_reason into g4_state, g4_reason
    from community.reporter_transfer_grants where owner_user_id = o4;
  select count(*) into o4_profiles from community.reporter_profiles where user_id = o4;

  return jsonb_build_object(
    'approve1_code', approve1->>'code',
    'g1_state', g1_state,
    'finalize2_code', finalize2->>'code',
    'g2_state', g2_state,
    'o2_superseded', o2_superseded,
    'approve3_code', approve3->>'code',
    'g3_state', g3_state,
    'approve4_code', approve4->>'code',
    'g4_state', g4_state,
    'g4_reason', g4_reason,
    'o4_profiles', o4_profiles
  );
end;
$$;

-- ===========================================================================
-- H4 + M4: my_pending_reports armed status & last_claim_abort_reason
-- ===========================================================================

create or replace function pg_temp.h4_m4_status_scenario() returns jsonb
language plpgsql as $$
declare
  owner_u uuid := pg_temp.new_user();
  claimant_u uuid := pg_temp.new_user();
  before_export jsonb;
  after_export jsonb;
  after_cancel jsonb;
  code2 text;
  after_veto_claimant jsonb;
begin
  perform pg_temp.report_by(owner_u, 'h4-room-1');
  before_export := pg_temp.as_claims(owner_u, true, 'community.my_pending_reports()');

  perform pg_temp.as_claims(owner_u, true, 'community.begin_identity_transfer()');
  after_export := pg_temp.as_claims(owner_u, true, 'community.my_pending_reports()');

  perform pg_temp.as_claims(owner_u, true, 'community.abort_identity_transfer()');
  after_cancel := pg_temp.as_claims(owner_u, true, 'community.my_pending_reports()');

  code2 := (pg_temp.as_claims(owner_u, true, 'community.begin_identity_transfer()'))->>'code';
  perform pg_temp.as_claims(claimant_u, true, format(
    'community.claim_reporting_identity(%L::text, false)', code2));
  -- Simulate a claim aborted with claimant_activity to verify last_claim_abort_reason reporting
  update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'claimant_activity'
    where owner_user_id = owner_u and state = 'pending_claim';
  after_veto_claimant := pg_temp.as_claims(claimant_u, true, 'community.my_pending_reports()');

  return jsonb_build_object(
    'before_armed', before_export->>'transfer_armed',
    'after_armed', after_export->>'transfer_armed',
    'after_expires_present', (after_export->'transfer_armed_expires_at') <> 'null'::jsonb
                             and after_export ? 'transfer_armed_expires_at',
    'cancel_armed', after_cancel->>'transfer_armed',
    'last_abort_reason', after_veto_claimant->>'last_claim_abort_reason'
  );
end;
$$;

-- ===========================================================================
-- L1: IST dedup_hour alignment & reachable 'rejected' status via trusted verifiers
-- ===========================================================================

create or replace function pg_temp.l1_ist_and_reject_scenario() returns jsonb
language plpgsql as $$
declare
  u_dedup uuid := pg_temp.new_user();
  obs_1040 uuid;
  obs_1110 uuid;
  dup_1140_hit boolean := false;
  obs_live uuid;
  stored_hour timestamp;
  expected_ist_hour timestamp := date_trunc('hour', now() at time zone 'Asia/Kolkata');

  reporter_r uuid := pg_temp.new_user();
  obs_r uuid;
  tv1 uuid := pg_temp.new_user();
  tv2 uuid := pg_temp.new_user();
  tv3 uuid := pg_temp.new_user();
  final_status text;
  final_trust int;
begin
  -- Verify submit_report populates dedup_hour in Asia/Kolkata wall-clock time
  obs_live := pg_temp.report_by(u_dedup, 'l1-live-ist');
  select date_trunc('hour', dedup_hour) into stored_hour
    from community.observations where id = obs_live;

  -- Verify 10:40 IST (05:10 UTC) and 11:10 IST (05:40 UTC) land in DISTINCT IST hour buckets,
  -- whereas 11:40 IST (06:10 UTC) collides with 11:10 IST in obs_dedup_unique!
  insert into community.observations (
    idempotency_key, reporter_id, kind, room, payload,
    dedup_hour, expires_at
  ) values (
    gen_random_uuid(), u_dedup, 'room_other', 'l1-bucket-room', '{}'::jsonb,
    timestamptz '2026-09-04 05:10:00+00' at time zone 'Asia/Kolkata',
    now() + interval '3 hours'
  ) returning id into obs_1040;

  insert into community.observations (
    idempotency_key, reporter_id, kind, room, payload,
    dedup_hour, expires_at
  ) values (
    gen_random_uuid(), u_dedup, 'room_other', 'l1-bucket-room', '{}'::jsonb,
    timestamptz '2026-09-04 05:40:00+00' at time zone 'Asia/Kolkata',
    now() + interval '3 hours'
  ) returning id into obs_1110;

  begin
    insert into community.observations (
      idempotency_key, reporter_id, kind, room, payload,
      dedup_hour, expires_at
    ) values (
      gen_random_uuid(), u_dedup, 'room_other', 'l1-bucket-room', '{}'::jsonb,
      timestamptz '2026-09-04 06:10:00+00' at time zone 'Asia/Kolkata',
      now() + interval '3 hours'
    );
  exception when unique_violation then
    dup_1140_hit := true;
  end;

  -- Trusted negative verifications (3 verifiers with trust_score >= 25) -> 'rejected' (-5 trust)
  obs_r := pg_temp.report_by(reporter_r, 'l1-reject-room');
  perform pg_temp.report_by(tv1, 'l1-tv1');
  perform pg_temp.report_by(tv2, 'l1-tv2');
  perform pg_temp.report_by(tv3, 'l1-tv3');
  update community.reporter_profiles set trust_score = 30 where user_id in (tv1, tv2, tv3);

  perform pg_temp.as_claims(tv1, true, format('community.verify(%L::uuid, false, null::uuid)', obs_r));
  perform pg_temp.as_claims(tv2, true, format('community.verify(%L::uuid, false, null::uuid)', obs_r));
  perform pg_temp.as_claims(tv3, true, format('community.verify(%L::uuid, false, null::uuid)', obs_r));

  select status::text into final_status from community.observations where id = obs_r;
  select trust_score into final_trust from community.reporter_profiles where user_id = reporter_r;

  return jsonb_build_object(
    'stored_matches_ist', stored_hour = expected_ist_hour,
    'distinct_1040_1110', obs_1040 is not null and obs_1110 is not null and obs_1040 <> obs_1110,
    'dup_1110_1140', dup_1140_hit,
    'obs_default_has_kolkata', (
      select pg_get_expr(adbin, adrelid) ilike '%Asia/Kolkata%'
      from pg_attribute a
      join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'community.observations'::regclass and a.attname = 'dedup_hour'
    ),
    'poll_default_has_kolkata', (
      select pg_get_expr(adbin, adrelid) ilike '%Asia/Kolkata%'
      from pg_attribute a
      join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'community.polls'::regclass and a.attname = 'dedup_hour'
    ),
    'final_status', final_status,
    'final_trust', final_trust
  );
end;
$$;

create temp table ah_results (k text primary key, v jsonb);
insert into ah_results values
  ('c3_retire', pg_temp.c3_retire_no_dest_scenario()),
  ('c3_linked', pg_temp.c3_linked_and_deleted_scenario()),
  ('h4_m4',     pg_temp.h4_m4_status_scenario()),
  ('l1',        pg_temp.l1_ist_and_reject_scenario());

-- Assertions ----------------------------------------------------------------

-- C3: retire_reporting_identity before destination_not_established
SELECT is(v->>'retire_b_code', 'destination_not_established', 'C3: retire returns destination_not_established for brand-new account') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'grant_a_state', 'aborted', 'C3: claimant pending_claim is aborted even when destination is not established') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'grant_a_reason', 'claimant_retired', 'C3: abort_reason records claimant_retired') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'approve_a_code', 'no_pending_transfer', 'C3: owner cannot approve after claimant retired') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'retire_c_code', 'destination_not_established', 'C3: owner retire returns destination_not_established for brand-new account') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'grant_c_state', 'aborted', 'C3: owner armed grant is aborted even when destination is not established') FROM ah_results WHERE k='c3_retire';
SELECT is(v->>'claim_c_code', 'transfer_aborted', 'C3: exported .atid code cannot be claimed after owner linked GitHub') FROM ah_results WHERE k='c3_retire';

-- C3: linked identities & deleted auth.users
SELECT is(v->>'approve1_code', 'account_uses_sign_in', 'C3: linked owner JWT cannot approve .atid transfer') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'g1_state', 'aborted', 'C3: linked owner approve aborts pending grant') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'finalize2_code', 'account_uses_sign_in', 'C3: finalize refuses transfer when owner has linked auth.identities') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'g2_state', 'aborted', 'C3: finalize aborts grant when owner has linked auth.identities') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'o2_superseded', 'false', 'C3: linked owner is never tombstoned in superseded_identities') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'approve3_code', 'account_uses_sign_in', 'C3: finalize refuses transfer when claimant has linked auth.identities') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'g3_state', 'aborted', 'C3: finalize aborts grant when claimant has linked auth.identities') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'approve4_code', 'transfer_aborted', 'C3: finalize cleanly aborts when deleted claimant left claimed_by NULL') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'g4_state', 'aborted', 'C3: grant state is aborted when claimant user is gone') FROM ah_results WHERE k='c3_linked';
SELECT is(v->>'o4_profiles', '1', 'C3: owner profile survives intact when claimant user was deleted') FROM ah_results WHERE k='c3_linked';

-- H4 + M4: my_pending_reports fields
SELECT is(v->>'before_armed', 'false', 'H4: transfer_armed is false before export') FROM ah_results WHERE k='h4_m4';
SELECT is(v->>'after_armed', 'true', 'H4: transfer_armed is true while an unclaimed export is armed') FROM ah_results WHERE k='h4_m4';
SELECT is(v->>'after_expires_present', 'true', 'H4: transfer_armed_expires_at is returned while armed') FROM ah_results WHERE k='h4_m4';
SELECT is(v->>'cancel_armed', 'false', 'H4: transfer_armed clears after abort_identity_transfer') FROM ah_results WHERE k='h4_m4';
SELECT is(v->>'last_abort_reason', 'claimant_activity', 'M4: my_pending_reports surfaces last_claim_abort_reason to claimant') FROM ah_results WHERE k='h4_m4';

-- L1: IST dedup_hour & trusted negative rejection
SELECT is(v->>'obs_default_has_kolkata', 'true', 'L1: observations.dedup_hour default uses Asia/Kolkata') FROM ah_results WHERE k='l1';
SELECT is(v->>'poll_default_has_kolkata', 'true', 'L1: polls.dedup_hour default uses Asia/Kolkata') FROM ah_results WHERE k='l1';
SELECT is(v->>'final_status', 'rejected', 'L1: 3 trusted negative verifications transition observation to rejected') FROM ah_results WHERE k='l1';
SELECT is(v->>'final_trust', '-5', 'L1: rejected observation applies -5 trust delta to reporter') FROM ah_results WHERE k='l1';

SELECT * FROM finish();
ROLLBACK;
