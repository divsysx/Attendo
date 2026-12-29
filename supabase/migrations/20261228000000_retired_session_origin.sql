-- Retired patterns have no live foreign identity. Preserve their origin separately
-- so extra classes and multiple retired slots can still share a date.
alter table attendance.sessions
  add column is_retired boolean not null default false;
