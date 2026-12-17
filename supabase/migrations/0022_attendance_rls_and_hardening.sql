-- 0022_attendance_rls_and_hardening.sql
-- Phase 1: Backend Security & Performance Hardening.
--
-- Addresses five items across schemas `attendance` and `community`:
--   * [HIGH-1]   Block anonymous JWTs ("is_anonymous": true) on all five
--                attendance.* tables via attendance.is_linked_account(uuid).
--   * [MEDIUM-1] Clamp future client_updated_at skew (+5 minutes max) in
--                attendance.stamp_insert() and attendance.lww_touch().
--   * [LOW-1]    Add missing indexes on community.verifications,
--                attendance.patterns, attendance.sessions, and a partial index
--                on community.reporter_transfer_grants(claimed_by).
--   * [LOW-2]    Wrap bare auth.uid() calls in (select auth.uid()) InitPlan
--                subqueries across five community RLS policies.
--   * [LOW-3]    Pin search_path = '' on non-SECURITY DEFINER helper functions
--                without changing their bodies or grants.
--
-- Idempotent: every statement uses create-or-replace, drop-if-exists-then-create,
-- or create-index-if-not-exists, per project convention.

-- ============================================================================
-- [HIGH-1] Block anonymous JWTs on attendance.*
-- ============================================================================
-- Supabase anonymous sign-ins carry the `authenticated` Postgres role with
-- `"is_anonymous": true` in the JWT. Attendance sync is strictly for linked
-- accounts (accountless / anonymous community identities stay local-only).

create or replace function attendance.is_linked_account(p_user_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    (select auth.uid()) = p_user_id
    and coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) = false;
$$;

revoke execute on function attendance.is_linked_account(uuid) from public, anon;
grant execute on function attendance.is_linked_account(uuid) to authenticated;

-- Replace all 15 RLS policies across attendance.{accounts,semesters,courses,patterns,sessions}.

-- accounts
drop policy if exists accounts_select on attendance.accounts;
create policy accounts_select on attendance.accounts
  for select to authenticated
  using (attendance.is_linked_account(user_id));

drop policy if exists accounts_insert on attendance.accounts;
create policy accounts_insert on attendance.accounts
  for insert to authenticated
  with check (attendance.is_linked_account(user_id));

drop policy if exists accounts_update on attendance.accounts;
create policy accounts_update on attendance.accounts
  for update to authenticated
  using (attendance.is_linked_account(user_id))
  with check (attendance.is_linked_account(user_id));

-- semesters
drop policy if exists semesters_select on attendance.semesters;
create policy semesters_select on attendance.semesters
  for select to authenticated
  using (attendance.is_linked_account(user_id));

drop policy if exists semesters_insert on attendance.semesters;
create policy semesters_insert on attendance.semesters
  for insert to authenticated
  with check (attendance.is_linked_account(user_id));

drop policy if exists semesters_update on attendance.semesters;
create policy semesters_update on attendance.semesters
  for update to authenticated
  using (attendance.is_linked_account(user_id))
  with check (attendance.is_linked_account(user_id));

-- courses
drop policy if exists courses_select on attendance.courses;
create policy courses_select on attendance.courses
  for select to authenticated
  using (attendance.is_linked_account(user_id));

drop policy if exists courses_insert on attendance.courses;
create policy courses_insert on attendance.courses
  for insert to authenticated
  with check (attendance.is_linked_account(user_id));

drop policy if exists courses_update on attendance.courses;
create policy courses_update on attendance.courses
  for update to authenticated
  using (attendance.is_linked_account(user_id))
  with check (attendance.is_linked_account(user_id));

-- patterns
drop policy if exists patterns_select on attendance.patterns;
create policy patterns_select on attendance.patterns
  for select to authenticated
  using (attendance.is_linked_account(user_id));

drop policy if exists patterns_insert on attendance.patterns;
create policy patterns_insert on attendance.patterns
  for insert to authenticated
  with check (attendance.is_linked_account(user_id));

drop policy if exists patterns_update on attendance.patterns;
create policy patterns_update on attendance.patterns
  for update to authenticated
  using (attendance.is_linked_account(user_id))
  with check (attendance.is_linked_account(user_id));

-- sessions
drop policy if exists sessions_select on attendance.sessions;
create policy sessions_select on attendance.sessions
  for select to authenticated
  using (attendance.is_linked_account(user_id));

drop policy if exists sessions_insert on attendance.sessions;
create policy sessions_insert on attendance.sessions
  for insert to authenticated
  with check (attendance.is_linked_account(user_id));

drop policy if exists sessions_update on attendance.sessions;
create policy sessions_update on attendance.sessions
  for update to authenticated
  using (attendance.is_linked_account(user_id))
  with check (attendance.is_linked_account(user_id));

-- ============================================================================
-- [MEDIUM-1] Clamp future clock skew (+5 minutes) in stamp_insert & lww_touch
-- ============================================================================
-- Prevents a skewed or malicious future device clock from writing a far-future
-- client_updated_at that permanently blocks subsequent honest-clock LWW updates.

create or replace function attendance.stamp_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  NEW.client_updated_at := least(
    NEW.client_updated_at,
    pg_catalog.now() + interval '5 minutes'
  );
  NEW.revision := pg_catalog.nextval('attendance.change_seq');
  NEW.updated_at := pg_catalog.now();
  return NEW;
end;
$$;

create or replace function attendance.lww_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  NEW.client_updated_at := least(
    NEW.client_updated_at,
    pg_catalog.now() + interval '5 minutes'
  );

  -- Last-write-wins on the writing device's clock (after skew clamping).
  -- NOT strictly-newer (<=) leaves the stored row untouched (idempotent no-op).
  if NEW.client_updated_at <= OLD.client_updated_at then
    return OLD;
  end if;

  -- Ownership can never change hands.
  NEW.user_id := OLD.user_id;

  -- Server-controlled bookkeeping.
  NEW.revision := pg_catalog.nextval('attendance.change_seq');
  NEW.updated_at := pg_catalog.now();
  return NEW;
end;
$$;

revoke execute on function attendance.stamp_insert() from public, anon, authenticated;
revoke execute on function attendance.lww_touch() from public, anon, authenticated;

-- ============================================================================
-- [LOW-1] Missing indexes
-- ============================================================================

create index if not exists verifications_by_obs_verdict
  on community.verifications (observation_id, verdict);

create index if not exists patterns_course_user_idx
  on attendance.patterns (course_id, user_id);

create index if not exists sessions_course_user_idx
  on attendance.sessions (course_id, user_id);

create index if not exists transfer_grants_claimed_by_idx
  on community.reporter_transfer_grants (claimed_by)
  where claimed_by is not null;

-- ============================================================================
-- [LOW-2] RLS InitPlan optimization on community policies
-- ============================================================================
-- Wrap auth.uid() in a scalar subquery (select auth.uid()) so Postgres
-- evaluates it once per statement (InitPlan) rather than per scanned row.

drop policy if exists observations_read_own on community.observations;
create policy observations_read_own
  on community.observations
  for select
  to authenticated
  using (reporter_id = (select auth.uid()));

drop policy if exists verifications_read_own on community.verifications;
create policy verifications_read_own
  on community.verifications
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists polls_read_active on community.polls;
create policy polls_read_active
  on community.polls
  for select
  to authenticated
  using (
    (status = 'open' and closes_at > now())
    or creator_id = (select auth.uid())
  );

drop policy if exists poll_votes_read_own on community.poll_votes;
create policy poll_votes_read_own
  on community.poll_votes
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists reporter_profiles_read_own on community.reporter_profiles;
create policy reporter_profiles_read_own
  on community.reporter_profiles
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- ============================================================================
-- [LOW-3] Pin search_path = '' on non-SECURITY DEFINER helper functions
-- ============================================================================
-- Bodies and grants are preserved verbatim from their latest definitions
-- (0002/0009 for is_authenticated, 0012 for fresh_undo_window, 0015 for
-- transfer_veto_window and transfer_armed_ttl).

create or replace function community.is_authenticated()
returns boolean
language sql
stable
set search_path = ''
as $$
  select auth.uid() is not null;
$$;

create or replace function community.fresh_undo_window()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '30 seconds';
$$;

create or replace function community.transfer_veto_window()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '24 hours';
$$;

create or replace function community.transfer_armed_ttl()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '72 hours';
$$;

-- Re-affirm exact execute grants (0002_rls.sql / 0009_withdrawal_undo_rpcs.sql:
-- is_authenticated() is granted to public; policy-constant helpers stay revoked).
grant execute on function community.is_authenticated() to public;
revoke execute on function community.fresh_undo_window() from public, anon, authenticated;
revoke execute on function community.transfer_veto_window() from public, anon, authenticated;
revoke execute on function community.transfer_armed_ttl() from public, anon, authenticated;
