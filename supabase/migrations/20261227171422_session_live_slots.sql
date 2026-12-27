-- 0020 coalesced missing patterns to one UUID. Extra classes and retired
-- sessions have no recurring slot and must be able to share a date.
drop index if exists attendance.sessions_pattern_date_live;
create unique index sessions_pattern_date_live
  on attendance.sessions (user_id, pattern_id, date)
  where deleted_at is null and pattern_id is not null;

comment on index attendance.sessions_pattern_date_live is
  'One live session per account, recurring pattern and date.';
