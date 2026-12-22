-- pgTAP: cloud & backend hardening tests for migration 20261222120000_cloud_hardening.sql.
-- Run: supabase test db  (requires the local stack: supabase start)
--
-- Covers:
--   * A3-1: Campus timezone ('Asia/Kolkata') in claim_expiry, expiry_for,
--           submit_report (future claims & class reports), and create_poll.
--   * A3-3: expiry_for volatility (STABLE, not IMMUTABLE), yesterday class_date
--           rejection (date_out_of_range instead of 500 CHECK violation),
--           validate_payload new_date/section/subject bounds, and p_section /
--           p_subject bounds in submit_report and create_poll.
--   * A4-1: retire_reporting_identity aborts pending claims held as claimant;
--           finalize_transfer refuses tombstoned claimer or owner.
--   * A4-4: require_profile and claim_reporting_identity auto-retire stale
--           expired grants so identity_frozen never sticks; claimant can abort
--           their own pending claim via abort_identity_transfer; linked
--           non-anonymous accounts (is_anonymous = false / absent) are refused
--           by begin_identity_transfer and claim_reporting_identity with
--           account_uses_sign_in.
--   * A2-3: partial semantic index courses_active_semantic_idx on
--           attendance.courses.

BEGIN;
SELECT plan(25);

-- Helpers -------------------------------------------------------------------

create or replace function pg_temp.new_user() returns uuid
language plpgsql as $$
declare uid uuid;
begin
  insert into auth.users (id, email)
  values (gen_random_uuid(), 'ch_' || gen_random_uuid() || '@test.local')
  returning id into uid;
  return uid;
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

create or replace function pg_temp.rpc_denied(p_fn text) returns boolean
language plpgsql as $$
declare uid uuid := pg_temp.new_user();
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', uid, 'is_anonymous', true)::text, true);
  perform set_config('request.jwt.claim.sub', uid::text, true);
  execute 'select ' || p_fn;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return false;
exception when others then
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return true;
end;
$$;

-- ===========================================================================
-- A3-1 & A3-3: Campus timezone ('Asia/Kolkata') & input hardening
-- ===========================================================================

SELECT is(
  community.campus_timezone(),
  'Asia/Kolkata',
  'A3-1: campus_timezone() returns Asia/Kolkata'
);

SELECT is(
  community.campus_today(),
  (now() at time zone 'Asia/Kolkata')::date,
  'A3-1: campus_today() matches current date in Asia/Kolkata'
);

-- 14:00-15:00 IST claim expires at 15:30 IST = 10:00 UTC (NOT 15:30 UTC).
SELECT is(
  community.claim_expiry('2026-09-04'::date, 15::smallint),
  timestamptz '2026-09-04 15:30:00+05:30',
  'A3-1: claim_expiry computes target_end_hour + 30m in Asia/Kolkata'
);

-- Class report on 2026-09-04 expires at 20:00 IST = 14:30 UTC (NOT 20:00 UTC).
SELECT is(
  community.expiry_for('class_cancelled'::community.report_kind, '2026-09-04'::date, 10::smallint),
  timestamptz '2026-09-04 20:00:00+05:30',
  'A3-1: expiry_for computes 20:00 in Asia/Kolkata for class-bound reports'
);

-- expiry_for calls now() on the room-only branch; must be STABLE ('s'), not IMMUTABLE ('i').
SELECT is(
  (select p.provolatile::text
   from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'community' and p.proname = 'expiry_for'),
  's',
  'A3-3: community.expiry_for volatility is STABLE (not IMMUTABLE)'
);

-- Yesterday class_date must return date_out_of_range (not 500 CHECK violation) and keep report_count = 0.
CREATE TEMP TABLE pg_temp.s_yesterday (r jsonb, cnt int);
DO $$
declare
  u uuid := pg_temp.new_user();
  y date := (now() at time zone 'Asia/Kolkata')::date - 1;
  res jsonb;
  c int;
begin
  res := pg_temp.as_claims(u, true, format(
    'community.submit_report(%L::text, null::text, null::text, null::text, %L::date, 10::smallint, %L::jsonb, null::text, %L::uuid)',
    'class_cancelled', y, '{}', gen_random_uuid()
  ));
  select coalesce(report_count, 0) into c
  from community.reporter_profiles where user_id = u;
  insert into pg_temp.s_yesterday values (res, coalesce(c, 0));
end $$;

SELECT is(
  (select r->>'code' from pg_temp.s_yesterday),
  'date_out_of_range',
  'A3-3: yesterday class_date is refused cleanly with date_out_of_range'
);
SELECT is(
  (select cnt from pg_temp.s_yesterday),
  0,
  'A3-3: refused yesterday class_date does not increment report_count'
);

-- validate_payload rejects malformed / out-of-range new_date and oversized payload section/subject.
SELECT ok(
  community.validate_payload(
    'class_moved'::community.report_kind,
    '{"new_date": "1900-01-01"}'::jsonb,
    null, (now() at time zone 'Asia/Kolkata')::date, 10::smallint
  ) is not null,
  'A3-3: validate_payload rejects out-of-range new_date (1900-01-01)'
);

SELECT ok(
  community.validate_payload(
    'class_moved'::community.report_kind,
    '{"new_date": "not-a-date"}'::jsonb,
    null, (now() at time zone 'Asia/Kolkata')::date, 10::smallint
  ) is not null,
  'A3-3: validate_payload rejects non-ISO new_date'
);

SELECT ok(
  community.validate_payload(
    'room_other'::community.report_kind,
    jsonb_build_object('section', repeat('s', 41)),
    '203', null, null
  ) is not null,
  'A3-3: validate_payload rejects payload.section over 40 chars'
);

SELECT is(
  (pg_temp.as_claims(pg_temp.new_user(), true, format(
    'community.submit_report(%L::text, %L::text, %L::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '203', repeat('s', 41), '{}', gen_random_uuid()
  ))->>'code'),
  'invalid_payload',
  'A3-3: submit_report rejects p_section over 40 chars'
);

SELECT is(
  (pg_temp.as_claims(pg_temp.new_user(), true, format(
    'community.create_poll(%L::text, null::text, %L::text, null::date, null::smallint, %L::text, %L::jsonb, %L::uuid)',
    '203', repeat('x', 121), 'Is room free?', '["Yes","No"]', gen_random_uuid()
  ))->>'code'),
  'invalid_payload',
  'A3-3: create_poll rejects p_subject over 120 chars'
);

-- ===========================================================================
-- A4-1: Retiring temp anon B aborts B's pending claim; finalize blocks tombstoned claimer
-- ===========================================================================
CREATE TEMP TABLE pg_temp.s_retire_claim (
  grant_state text,
  abort_reason text,
  approve_code text,
  owner_still_alive boolean,
  direct_finalize_code text
);
DO $$
declare
  owner_a uuid := pg_temp.new_user();
  temp_b  uuid := pg_temp.new_user();
  dest_x  uuid := pg_temp.new_user();
  began   jsonb;
  claimed jsonb;
  retired jsonb;
  appr    jsonb;
  g_state text;
  g_reason text;
  owner_ok boolean;
  -- Second grant for direct finalize_transfer defense-in-depth check
  owner_c uuid := pg_temp.new_user();
  dead_d  uuid := pg_temp.new_user();
  gid     uuid;
  fin     jsonb;
begin
  -- Seed profiles for owner_a, temp_b, dest_x
  perform pg_temp.as_claims(owner_a, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '203', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(temp_b, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '204', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(dest_x, false, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '205', '{}', gen_random_uuid()));

  began   := pg_temp.as_claims(owner_a, true, 'community.begin_identity_transfer()');
  claimed := pg_temp.as_claims(temp_b, true, format('community.claim_reporting_identity(%L::text, true)', began->>'code'));
  retired := pg_temp.as_claims(temp_b, true, format('community.retire_reporting_identity(%L::uuid)', dest_x));

  select state, abort_reason into g_state, g_reason
  from community.reporter_transfer_grants where owner_user_id = owner_a order by created_at desc limit 1;

  appr := pg_temp.as_claims(owner_a, true, 'community.approve_identity_transfer()');
  select exists(select 1 from community.reporter_profiles where user_id = owner_a)
     and not exists(select 1 from community.superseded_identities where old_user_id = owner_a)
    into owner_ok;

  -- Defense-in-depth: directly test finalize_transfer when claimer is already tombstoned
  insert into community.reporter_profiles (user_id) values (owner_c);
  insert into community.superseded_identities (old_user_id) values (dead_d);
  insert into community.reporter_transfer_grants (
    owner_user_id, code_hash, state, claimed_by, claimed_at, claim_deadline, owner_approved_at
  ) values (
    owner_c, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'),
    'pending_claim', dead_d, now() - interval '1 hour', now() - interval '1 minute', now()
  ) returning id into gid;
  fin := community.finalize_transfer(gid);

  insert into pg_temp.s_retire_claim values (g_state, g_reason, appr->>'code', owner_ok, fin->>'code');
end $$;

SELECT is(
  (select grant_state from pg_temp.s_retire_claim),
  'aborted',
  'A4-1: retire_reporting_identity aborts pending claim where caller is claimed_by'
);
SELECT is(
  (select abort_reason from pg_temp.s_retire_claim),
  'claimant_retired',
  'A4-1: aborted grant records abort_reason = claimant_retired'
);
SELECT ok(
  (select owner_still_alive from pg_temp.s_retire_claim),
  'A4-1: owner identity survives untouched after claimant retires'
);
SELECT is(
  (select direct_finalize_code from pg_temp.s_retire_claim),
  'transfer_aborted',
  'A4-1: finalize_transfer refuses and aborts if claimer is already in superseded_identities'
);

-- ===========================================================================
-- A4-4: Stale frozen grant auto-retires in require_profile & claim; claimant self-abort; linked account block
-- ===========================================================================
CREATE TEMP TABLE pg_temp.s_frozen (
  write_ok_after_expiry boolean,
  new_claim_ok_after_expiry boolean,
  claimant_abort_state text,
  write_ok_after_abort boolean,
  linked_begin_code text,
  linked_claim_code text,
  absent_claim_begin_code text
);
DO $$
declare
  owner1 uuid := pg_temp.new_user();
  claim1 uuid := pg_temp.new_user();
  owner2 uuid := pg_temp.new_user();
  began1 jsonb;
  began2 jsonb;
  w_exp  jsonb;
  c_new  jsonb;

  owner3 uuid := pg_temp.new_user();
  claim3 uuid := pg_temp.new_user();
  began3 jsonb;
  ab_c   jsonb;
  w_ab   jsonb;

  linked_u uuid := pg_temp.new_user();
  owner4   uuid := pg_temp.new_user();
  began4   jsonb;
  lb       jsonb;
  lc       jsonb;
  ab       jsonb;
begin
  -- Scenario A: expired replacement grant must auto-unfreeze on write AND allow new claim
  perform pg_temp.as_claims(owner1, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '301', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(claim1, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '302', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(owner2, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '303', '{}', gen_random_uuid()));

  began1 := pg_temp.as_claims(owner1, true, 'community.begin_identity_transfer()');
  perform pg_temp.as_claims(claim1, true, format('community.claim_reporting_identity(%L::text, true)', began1->>'code'));
  -- Age grant past claim_deadline + transfer_veto_window() (48h+ ago) WITHOUT calling my_pending_reports
  update community.reporter_transfer_grants
     set claim_deadline = now() - interval '25 hours'
   where owner_user_id = owner1 and state = 'pending_claim';

  -- Calling submit_report directly (via require_profile) must auto-retire and succeed!
  w_exp := pg_temp.as_claims(claim1, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '304', '{}', gen_random_uuid()));

  -- Now repeat with another expired claim and call claim_reporting_identity directly without my_pending_reports
  began2 := pg_temp.as_claims(owner2, true, 'community.begin_identity_transfer()');
  c_new  := pg_temp.as_claims(claim1, true, format('community.claim_reporting_identity(%L::text, true)', began2->>'code'));

  -- Scenario B: claimant aborts their own pending replacement claim and immediately unfreezes
  perform pg_temp.as_claims(owner3, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '305', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(claim3, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '306', '{}', gen_random_uuid()));
  began3 := pg_temp.as_claims(owner3, true, 'community.begin_identity_transfer()');
  perform pg_temp.as_claims(claim3, true, format('community.claim_reporting_identity(%L::text, true)', began3->>'code'));
  ab_c := pg_temp.as_claims(claim3, true, 'community.abort_identity_transfer()');
  w_ab := pg_temp.as_claims(claim3, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '307', '{}', gen_random_uuid()));

  -- Scenario C: linked (non-anonymous) account is blocked from begin and claim
  perform pg_temp.as_claims(linked_u, false, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '308', '{}', gen_random_uuid()));
  perform pg_temp.as_claims(owner4, true, format(
    'community.submit_report(%L::text, %L::text, null::text, null::text, null::date, null::smallint, %L::jsonb, null::text, %L::uuid)',
    'room_other', '309', '{}', gen_random_uuid()));
  began4 := pg_temp.as_claims(owner4, true, 'community.begin_identity_transfer()');

  lb := pg_temp.as_claims(linked_u, false, 'community.begin_identity_transfer()');
  lc := pg_temp.as_claims(linked_u, false, format('community.claim_reporting_identity(%L::text, true)', began4->>'code'));
  ab := pg_temp.as_claims(linked_u, null,  'community.begin_identity_transfer()');

  insert into pg_temp.s_frozen values (
    coalesce((w_exp->>'ok')::boolean, false),
    coalesce((c_new->>'ok')::boolean, false),
    ab_c->>'state',
    coalesce((w_ab->>'ok')::boolean, false),
    lb->>'code',
    lc->>'code',
    ab->>'code'
  );
end $$;

SELECT ok(
  (select write_ok_after_expiry from pg_temp.s_frozen),
  'A4-4: require_profile auto-retires stale replacement grant and allows write without my_pending_reports'
);
SELECT ok(
  (select new_claim_ok_after_expiry from pg_temp.s_frozen),
  'A4-4: claimant can start a new claim once stale replacement grant expired'
);
SELECT is(
  (select claimant_abort_state from pg_temp.s_frozen),
  'aborted',
  'A4-4: replacement claimant can abort their own pending claim via abort_identity_transfer'
);
SELECT ok(
  (select write_ok_after_abort from pg_temp.s_frozen),
  'A4-4: claimant is immediately unfrozen after aborting their own pending claim'
);
SELECT is(
  (select linked_begin_code from pg_temp.s_frozen),
  'account_uses_sign_in',
  'A4-4/Q3: linked GitHub account is refused by begin_identity_transfer'
);
SELECT is(
  (select linked_claim_code from pg_temp.s_frozen),
  'account_uses_sign_in',
  'A4-4/Q3: linked GitHub account is refused by claim_reporting_identity'
);
SELECT is(
  (select absent_claim_begin_code from pg_temp.s_frozen),
  'account_uses_sign_in',
  'A4-4/Q3: token missing is_anonymous claim is refused by begin_identity_transfer'
);

-- ===========================================================================
-- A2-3 & privilege lockdown
-- ===========================================================================
SELECT has_index(
  'attendance', 'courses', 'courses_active_semantic_idx',
  'A2-3: partial semantic index courses_active_semantic_idx exists on attendance.courses'
);

SELECT ok(
  pg_temp.rpc_denied('community.campus_timezone()')
  and pg_temp.rpc_denied('community.campus_today()'),
  'Privilege lockdown: campus_timezone() and campus_today() are revoked from authenticated'
);

SELECT * FROM finish();
ROLLBACK;
