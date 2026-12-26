-- Migration: optional Course.instructor column + explicit attendance.delete_my_cloud_data() RPC.
-- Strictly forward migration after 20261225000000_audit_hardening.sql.

alter table attendance.courses
  add column if not exists instructor text;

alter table attendance.courses
  drop constraint if exists course_instructor_not_blank,
  drop constraint if exists course_instructor_length;

alter table attendance.courses
  add constraint course_instructor_not_blank
    check (instructor is null or btrim(instructor) <> ''),
  add constraint course_instructor_length
    check (instructor is null or char_length(instructor) <= 120);

-- Hard-deletes ONLY the authenticated linked user's rows across all five
-- attendance.* tables in FK-safe order. Strictly rejects anon and anonymous
-- JWTs via attendance.is_linked_account(auth.uid()).
create or replace function attendance.delete_my_cloud_data()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not attendance.is_linked_account(v_uid) then
    raise exception 'linked_account_required' using errcode = '42501';
  end if;

  delete from attendance.sessions  where user_id = v_uid;
  delete from attendance.patterns  where user_id = v_uid;
  delete from attendance.courses   where user_id = v_uid;
  delete from attendance.semesters where user_id = v_uid;
  delete from attendance.accounts  where user_id = v_uid;
end;
$$;

revoke all on function attendance.delete_my_cloud_data() from public, anon;
grant execute on function attendance.delete_my_cloud_data() to authenticated;
