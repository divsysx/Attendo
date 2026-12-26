-- pgTAP: Course.instructor constraints and attendance.delete_my_cloud_data() RPC
-- (20261226000000_instructor_and_cloud_clear.sql).
-- Run: supabase test db

BEGIN;
SELECT plan(14);

-- Helpers -------------------------------------------------------------------

create or replace function pg_temp.new_linked_user() returns uuid
language plpgsql as $$
declare uid uuid;
begin
  insert into auth.users (id, email, is_anonymous)
  values (gen_random_uuid(), 'ic_' || gen_random_uuid() || '@test.local', false)
  returning id into uid;
  return uid;
end;
$$;

create or replace function pg_temp.new_anon_user() returns uuid
language plpgsql as $$
declare uid uuid;
begin
  insert into auth.users (id, email, is_anonymous)
  values (gen_random_uuid(), 'ic_anon_' || gen_random_uuid() || '@test.local', true)
  returning id into uid;
  return uid;
end;
$$;

create or replace function pg_temp.set_linked_claims(p_uid uuid) returns void
language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_uid, 'is_anonymous', false)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
end;
$$;

create or replace function pg_temp.reset_claims() returns void
language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end;
$$;

create or replace function pg_temp.seed_user_data(p_uid uuid) returns void
language plpgsql as $$
declare
  v_sem_id uuid := gen_random_uuid();
  v_course_id uuid := gen_random_uuid();
  v_pattern_id uuid := gen_random_uuid();
  v_session_id uuid := gen_random_uuid();
begin
  perform pg_temp.set_linked_claims(p_uid);

  insert into attendance.accounts (user_id, term_start, term_end, display_name, client_updated_at)
  values (p_uid, '2026-07-28', '2026-11-20', 'Student', now());

  insert into attendance.semesters (id, user_id, year, kind, start_date, end_date, client_updated_at)
  values (v_sem_id, p_uid, 2026, 'ODD', '2026-07-28', '2026-11-20', now());

  insert into attendance.courses (id, user_id, semester_id, name, code, instructor, client_updated_at)
  values (v_course_id, p_uid, v_sem_id, 'Signals', 'SIG', 'Dr. A. Sharma', now());

  insert into attendance.patterns (
    id, user_id, course_id, day_of_week, start_hour, units, kind, effective_from, client_updated_at
  ) values (
    v_pattern_id, p_uid, v_course_id, 1, 9, 1, 'LECTURE', '2026-07-28', now()
  );

  insert into attendance.sessions (
    id, user_id, course_id, pattern_id, date, start_hour, units_planned, status, kind, client_updated_at
  ) values (
    v_session_id, p_uid, v_course_id, v_pattern_id, '2026-08-03', 9, 1, 'HELD', 'LECTURE', now()
  );

  perform pg_temp.reset_claims();
end;
$$;

-- Setup users
create temp table pg_temp.uids (
  user_a uuid,
  user_b uuid,
  anon_u uuid
);
insert into pg_temp.uids values (
  pg_temp.new_linked_user(),
  pg_temp.new_linked_user(),
  pg_temp.new_anon_user()
);
grant select on pg_temp.uids to authenticated, anon;

-- 1-4: attendance.courses.instructor column constraints ----------------------

select pg_temp.set_linked_claims((select user_a from pg_temp.uids));

select lives_ok(
  format(
    $q$
    insert into attendance.courses (id, user_id, name, code, instructor, client_updated_at)
    values (gen_random_uuid(), %L, 'Null Instructor Course', 'NIC', null, now())
    $q$,
    (select user_a from pg_temp.uids)
  ),
  'courses.instructor accepts NULL'
);

select lives_ok(
  format(
    $q$
    insert into attendance.courses (id, user_id, name, code, instructor, client_updated_at)
    values (gen_random_uuid(), %L, 'Max Length Instructor', 'MLI', repeat('A', 120), now())
    $q$,
    (select user_a from pg_temp.uids)
  ),
  'courses.instructor accepts 120-char non-blank string'
);

select throws_ok(
  format(
    $q$
    insert into attendance.courses (id, user_id, name, code, instructor, client_updated_at)
    values (gen_random_uuid(), %L, 'Blank Instructor', 'BLK', '   ', now())
    $q$,
    (select user_a from pg_temp.uids)
  ),
  '23514',
  null,
  'courses.instructor rejects whitespace-only string'
);

select throws_ok(
  format(
    $q$
    insert into attendance.courses (id, user_id, name, code, instructor, client_updated_at)
    values (gen_random_uuid(), %L, 'Overlong Instructor', 'OVL', repeat('B', 121), now())
    $q$,
    (select user_a from pg_temp.uids)
  ),
  '23514',
  null,
  'courses.instructor rejects string longer than 120 chars'
);

select pg_temp.reset_claims();

-- Seed both user_a and user_b across all 5 attendance.* tables
select pg_temp.seed_user_data((select user_a from pg_temp.uids));
select pg_temp.seed_user_data((select user_b from pg_temp.uids));

-- 5-7: Security rejections on attendance.delete_my_cloud_data() -------------

-- 5: anon role has no EXECUTE privilege
select throws_ok(
  $q$
  set local role anon;
  select attendance.delete_my_cloud_data();
  $q$,
  '42501',
  null,
  'anon role cannot execute attendance.delete_my_cloud_data()'
);

-- 6: authenticated anonymous JWT (is_anonymous = true) rejected with 42501
select throws_ok(
  format(
    $q$
    set local role authenticated;
    select set_config('request.jwt.claims', %L, true);
    select set_config('request.jwt.claim.sub', %L, true);
    select attendance.delete_my_cloud_data();
    $q$,
    jsonb_build_object('sub', (select anon_u from pg_temp.uids), 'is_anonymous', true)::text,
    (select anon_u from pg_temp.uids)::text
  ),
  '42501',
  'linked_account_required',
  'anonymous authenticated JWT is rejected with 42501 linked_account_required'
);

-- 7: authenticated JWT with null sub rejected with 42501
select throws_ok(
  $q$
  set local role authenticated;
  select set_config('request.jwt.claims', '{}', true);
  select set_config('request.jwt.claim.sub', '', true);
  select attendance.delete_my_cloud_data();
  $q$,
  '42501',
  'linked_account_required',
  'missing auth.uid() is rejected with 42501 linked_account_required'
);

-- 8-14: Linked user_a deletes ONLY user_a's rows; user_b untouched ----------

select pg_temp.set_linked_claims((select user_a from pg_temp.uids));

select lives_ok(
  'select attendance.delete_my_cloud_data()',
  'linked user_a can execute attendance.delete_my_cloud_data()'
);

select lives_ok(
  'select attendance.delete_my_cloud_data()',
  'delete_my_cloud_data() is idempotent on already-empty account'
);

select pg_temp.reset_claims();

select is(
  (select count(*) from attendance.sessions where user_id = (select user_a from pg_temp.uids))
  + (select count(*) from attendance.patterns where user_id = (select user_a from pg_temp.uids))
  + (select count(*) from attendance.courses where user_id = (select user_a from pg_temp.uids))
  + (select count(*) from attendance.semesters where user_id = (select user_a from pg_temp.uids))
  + (select count(*) from attendance.accounts where user_id = (select user_a from pg_temp.uids)),
  0::bigint,
  'all five attendance.* tables have 0 rows for user_a after delete_my_cloud_data()'
);

select is(
  (select count(*) from attendance.sessions where user_id = (select user_b from pg_temp.uids)),
  1::bigint,
  'user_b sessions remain intact'
);

select is(
  (select count(*) from attendance.patterns where user_id = (select user_b from pg_temp.uids)),
  1::bigint,
  'user_b patterns remain intact'
);

select is(
  (select count(*) from attendance.courses where user_id = (select user_b from pg_temp.uids)),
  1::bigint,
  'user_b courses remain intact'
);

select is(
  (select count(*) from attendance.semesters where user_id = (select user_b from pg_temp.uids))
  + (select count(*) from attendance.accounts where user_id = (select user_b from pg_temp.uids)),
  2::bigint,
  'user_b semesters and accounts remain intact'
);

SELECT * FROM finish();
ROLLBACK;
