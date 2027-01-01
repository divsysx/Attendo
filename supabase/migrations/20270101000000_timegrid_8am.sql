-- One-hour slots start at 08:00 through 17:00. The existing pat_fits_grid
-- already caps patterns at 18:00. Apply the same cap to dated sessions.
alter table attendance.patterns
  drop constraint pat_start_hour,
  drop constraint pat_units,
  add constraint pat_start_hour check (start_hour between 8 and 17),
  add constraint pat_units check (units between 1 and 10);

alter table attendance.sessions
  drop constraint sess_start_hour,
  drop constraint sess_units_planned,
  add constraint sess_start_hour check (start_hour between 8 and 17),
  add constraint sess_units_planned check (units_planned between 1 and 10),
  add constraint sess_fits_grid check (start_hour + units_planned <= 18);

-- obs_target_interval still requires a one-hour claim. claim_expiry uses
-- the supplied end hour directly, so a first-slot claim expires at 09:30 IST.
alter table community.observations
  drop constraint obs_start_hour_range,
  drop constraint obs_target_start_range,
  drop constraint obs_target_end_range,
  add constraint obs_start_hour_range check (start_hour between 8 and 17),
  add constraint obs_target_start_range check (target_start_hour between 8 and 17),
  add constraint obs_target_end_range check (target_end_hour between 9 and 18);

alter table community.polls
  drop constraint poll_start_hour_range,
  add constraint poll_start_hour_range check (start_hour between 8 and 17);

-- Preserve the hardened RPCs and their grants. Only the start-hour checks
-- and validation messages change from the December 22 and 25 definitions.
create or replace function community.validate_payload(
  p_kind community.report_kind,
  p_payload jsonb,
  p_room text,
  p_class_date date,
  p_start_hour smallint
)
returns text
language plpgsql
security definer
set search_path = community, public, extensions
stable
as $$
declare
  new_room text;
  new_hour smallint;
  new_date_raw text;
  new_date_val date;
  payload_section text;
  payload_subject text;
  server_today date := community.campus_today();
begin
  -- No unexpected top-level keys beyond the known vocabulary.
  if exists (
    select 1
    from jsonb_object_keys(p_payload) k
    where k not in ('new_room', 'new_start_hour', 'new_date', 'subject', 'section')
  ) then
    return 'payload contains unknown fields';
  end if;

  if p_payload ? 'new_room' and jsonb_typeof(p_payload->'new_room') not in ('string', 'null') then
    return 'new_room must be a string';
  end if;
  new_room := nullif(btrim(p_payload->>'new_room'), '');

  -- start_hour: validate as text first so a non-numeric value (e.g. "abc")
  -- returns a friendly code instead of an unhandled cast exception.
  if p_payload ? 'new_start_hour' and jsonb_typeof(p_payload->'new_start_hour') <> 'null' then
    if p_payload->>'new_start_hour' !~ '^[0-9]{1,2}$' then
      return 'new_start_hour must be an integer between 8 and 17';
    end if;
    new_hour := (p_payload->>'new_start_hour')::smallint;
    if new_hour not between 8 and 17 then
      return 'new_start_hour must be between 8 and 17';
    end if;
  end if;

  -- new_date: strict ISO YYYY-MM-DD calendar date within campus_today() - 7 .. + 14.
  if p_payload ? 'new_date' and jsonb_typeof(p_payload->'new_date') <> 'null' then
    if jsonb_typeof(p_payload->'new_date') <> 'string' then
      return 'new_date must be an ISO date string (YYYY-MM-DD)';
    end if;
    new_date_raw := nullif(btrim(p_payload->>'new_date'), '');
    if new_date_raw is not null then
      if new_date_raw !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        return 'new_date must be formatted as YYYY-MM-DD';
      end if;
      begin
        new_date_val := new_date_raw::date;
      exception when others then
        return 'new_date is not a valid calendar date';
      end;
      if new_date_val not between server_today - 7 and server_today + 14 then
        return 'new_date must be within 7 days before to 14 days after today';
      end if;
    end if;
  end if;

  -- Payload section / subject length bounds.
  if p_payload ? 'section' and jsonb_typeof(p_payload->'section') <> 'null' then
    if jsonb_typeof(p_payload->'section') <> 'string' then
      return 'payload section must be a string';
    end if;
    payload_section := nullif(btrim(p_payload->>'section'), '');
    if payload_section is not null and char_length(payload_section) > 40 then
      return 'payload section must be at most 40 characters';
    end if;
  end if;

  if p_payload ? 'subject' and jsonb_typeof(p_payload->'subject') <> 'null' then
    if jsonb_typeof(p_payload->'subject') <> 'string' then
      return 'payload subject must be a string';
    end if;
    payload_subject := nullif(btrim(p_payload->>'subject'), '');
    if payload_subject is not null and char_length(payload_subject) > 120 then
      return 'payload subject must be at most 120 characters';
    end if;
  end if;

  case p_kind
    when 'class_room_changed', 'class_moved', 'class_moved_here', 'room_other' then
      if p_kind = 'class_room_changed' and (new_room is null or char_length(new_room) > 60) then
        return 'new_room is required for class_room_changed and must be at most 60 characters';
      end if;
      if new_room is not null and char_length(new_room) > 60 then
        return 'new_room must be at most 60 characters';
      end if;
    when 'class_time_changed' then
      if not p_payload ? 'new_start_hour' or jsonb_typeof(p_payload->'new_start_hour') = 'null' then
        return 'new_start_hour is required for class_time_changed';
      end if;
    when 'class_moved' then
      null;
    else
      if new_room is not null and char_length(new_room) > 60 then
        return 'new_room must be at most 60 characters';
      end if;
  end case;

  -- Room kinds need a room context; class kinds need date+hour context.
  if p_kind in ('room_occupied_despite_free', 'room_free_despite_busy',
                'class_moved_here', 'extra_class_in_room', 'room_other')
     and p_room is null then
    return 'room context is required for room observations';
  end if;

  if p_kind in ('class_moved', 'extra_class', 'class_cancelled', 'class_room_changed',
                'class_time_changed', 'class_missing_from_timetable', 'class_other')
     and (p_class_date is null or p_start_hour is null) then
    return 'class date and start hour are required for class observations';
  end if;

  return null;
end;
$$;

revoke execute on function community.validate_payload(community.report_kind, jsonb, text, date, smallint) from public, anon, authenticated;

create or replace function community.submit_report(
  p_kind text,
  p_room text,
  p_section text,
  p_subject text,
  p_class_date date,
  p_start_hour smallint,
  p_payload jsonb,
  p_note text,
  p_idempotency_key uuid,
  p_client_version_code bigint default 0,
  p_observation_type text default null,
  p_event_date date default null,
  p_target_start_hour smallint default null
)
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  profile community.reporter_profiles;
  kind community.report_kind;
  obs_type community.observation_type;
  room text;
  section text;
  subject text;
  class_date date;
  payload jsonb;
  note text;
  validation_error text;
  observation_id uuid;
  expires_at timestamptz;
  event_date date;
  target_start_hour smallint;
  target_end_hour smallint;
  server_today date := community.campus_today();
begin
  profile := community.require_profile();

  begin
    kind := p_kind::community.report_kind;
  exception when invalid_text_representation then
    return jsonb_build_object('ok', false, 'code', 'invalid_kind');
  end;

  begin
    obs_type := coalesce(p_observation_type, 'present')::community.observation_type;
  exception when invalid_text_representation then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'unknown observation type');
  end;
  if p_observation_type is null and p_class_date is not null then
    obs_type := 'historical';
  end if;

  room := nullif(btrim(p_room), '');
  section := nullif(btrim(p_section), '');
  subject := nullif(btrim(p_subject), '');
  note := nullif(btrim(p_note), '');
  payload := coalesce(p_payload, '{}'::jsonb);
  if jsonb_typeof(payload) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload');
  end if;

  if note is not null and char_length(note) > 280 then
    return jsonb_build_object('ok', false, 'code', 'note_too_long');
  end if;

  if room is not null and char_length(room) > 60 then
    return jsonb_build_object('ok', false, 'code', 'room_too_long');
  end if;

  if section is not null and char_length(section) > 40 then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'section must be at most 40 characters');
  end if;

  if subject is not null and char_length(subject) > 120 then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'subject must be at most 120 characters');
  end if;

  if p_class_date is not null and p_class_date not between
      server_today - 1 and server_today + 1 then
    return jsonb_build_object('ok', false, 'code', 'date_out_of_range');
  end if;
  class_date := p_class_date;

  if p_start_hour is not null and p_start_hour not between 8 and 17 then
    return jsonb_build_object('ok', false, 'code', 'invalid_start_hour');
  end if;

  validation_error := community.validate_payload(
    kind, payload, room, class_date, p_start_hour);
  if validation_error is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', validation_error);
  end if;

  event_date := p_event_date;
  target_start_hour := p_target_start_hour;
  target_end_hour := target_start_hour + 1;

  if obs_type = 'future' then
    if kind not in ('room_occupied_despite_free', 'room_free_despite_busy',
                    'class_moved_here', 'extra_class_in_room', 'room_other') then
      return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                                'message', 'future claims are about rooms');
    end if;
    if room is null then
      return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                                'message', 'room context is required for claims');
    end if;
    if event_date is null or event_date <> server_today then
      return jsonb_build_object('ok', false, 'code', 'date_out_of_range');
    end if;
    if target_start_hour is null or target_start_hour not between 8 and 17 then
      return jsonb_build_object('ok', false, 'code', 'invalid_start_hour');
    end if;
    if now() >= make_timestamptz(extract(year from event_date)::int,
                                 extract(month from event_date)::int,
                                 extract(day from event_date)::int,
                                 target_start_hour, 0, 0, community.campus_timezone()) then
      return jsonb_build_object('ok', false, 'code', 'invalid_target',
                                'message', 'that slot has already started — report what you see instead');
    end if;
    expires_at := community.claim_expiry(event_date, target_end_hour);
  else
    if event_date is not null or target_start_hour is not null then
      return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                                'message', 'only future claims carry a target slot');
    end if;
    expires_at := community.expiry_for(kind, class_date, p_start_hour);
    if class_date is not null and expires_at <= now() then
      if class_date < server_today then
        return jsonb_build_object('ok', false, 'code', 'date_out_of_range');
      end if;
      expires_at := now() + interval '30 minutes';
    end if;
  end if;

  if profile.restricted_until is not null and profile.restricted_until > now() then
    return jsonb_build_object('ok', false, 'code', 'restricted');
  end if;

  select o.id into observation_id
  from community.observations o
  where o.idempotency_key = p_idempotency_key and o.reporter_id = profile.user_id;
  if observation_id is not null then
    return jsonb_build_object('ok', true, 'id', observation_id,
                              'duplicate', true, 'server_now', now());
  end if;

  if not community.check_rate_limit('report', 10, interval '1 hour') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited_short');
  end if;
  if not community.check_rate_limit('report', 60, interval '1 day') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited_day');
  end if;

  begin
    insert into community.observations (
      idempotency_key, reporter_id, kind, room, section, subject,
      class_date, start_hour, payload, note, dedup_hour, expires_at,
      observation_type, event_date, target_start_hour, target_end_hour
    ) values (
      p_idempotency_key, profile.user_id, kind, room, section, subject,
      class_date, p_start_hour, payload, note,
      now() at time zone community.campus_timezone(),
      expires_at,
      obs_type, event_date, target_start_hour,
      case when obs_type = 'future' then target_end_hour end
    )
    returning id into observation_id;
  exception
    when unique_violation then
      select o.id into observation_id
      from community.observations o
      where o.idempotency_key = p_idempotency_key and o.reporter_id = profile.user_id;
      if observation_id is not null then
        return jsonb_build_object('ok', true, 'id', observation_id,
                                  'duplicate', true, 'server_now', now());
      end if;
      return jsonb_build_object('ok', false, 'code', 'duplicate_report');
  end;

  update community.reporter_profiles
  set report_count = report_count + 1
  where user_id = profile.user_id;

  perform community.record_abuse_event('report');

  return jsonb_build_object('ok', true, 'id', observation_id,
                            'expires_at', expires_at,
                            'server_now', now());
end;
$$;

revoke execute on function community.submit_report(
  text, text, text, text, date, smallint, jsonb, text, uuid, bigint,
  text, date, smallint) from public, anon;
grant execute on function community.submit_report(
  text, text, text, text, date, smallint, jsonb, text, uuid, bigint,
  text, date, smallint) to authenticated;

create or replace function community.create_poll(
  p_room text,
  p_section text,
  p_subject text,
  p_class_date date,
  p_start_hour smallint,
  p_question text,
  p_options jsonb,
  p_idempotency_key uuid,
  p_client_version_code bigint default 0
)
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  profile community.reporter_profiles;
  room text;
  section text;
  subject text;
  question text;
  options text[];
  option_count integer;
  i integer;
  poll_id uuid;
  server_today date := community.campus_today();
  closes_at timestamptz;
begin
  profile := community.require_profile();

  if profile.restricted_until is not null and profile.restricted_until > now() then
    return jsonb_build_object('ok', false, 'code', 'restricted');
  end if;

  room := nullif(btrim(p_room), '');
  section := nullif(btrim(p_section), '');
  subject := nullif(btrim(p_subject), '');
  question := nullif(btrim(p_question), '');

  if question is null or char_length(question) not between 3 and 160 then
    return jsonb_build_object('ok', false, 'code', 'invalid_question');
  end if;

  if room is null and (p_class_date is null or p_start_hour is null) then
    return jsonb_build_object('ok', false, 'code', 'context_required');
  end if;

  if p_start_hour is not null and p_start_hour not between 8 and 17 then
    return jsonb_build_object('ok', false, 'code', 'invalid_start_hour');
  end if;

  if p_class_date is not null and p_class_date not between
      server_today - 1 and server_today + 1 then
    return jsonb_build_object('ok', false, 'code', 'date_out_of_range');
  end if;

  if room is not null and char_length(room) > 60 then
    return jsonb_build_object('ok', false, 'code', 'room_too_long');
  end if;

  if section is not null and char_length(section) > 40 then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'section must be at most 40 characters');
  end if;

  if subject is not null and char_length(subject) > 120 then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'subject must be at most 120 characters');
  end if;

  if jsonb_typeof(p_options) <> 'array' then
    return jsonb_build_object('ok', false, 'code', 'invalid_options');
  end if;
  option_count := jsonb_array_length(p_options);
  if option_count not between 2 and 4 then
    return jsonb_build_object('ok', false, 'code', 'invalid_options');
  end if;

  options := array[]::text[];
  for i in 0..option_count - 1 loop
    declare
      label text := nullif(btrim(p_options->>i), '');
    begin
      if label is null or char_length(label) not between 1 and 40 then
        return jsonb_build_object('ok', false, 'code', 'invalid_option_label');
      end if;
      if label = any(options) then
        return jsonb_build_object('ok', false, 'code', 'invalid_option_label');
      end if;
      options := options || label;
    end;
  end loop;

  select p.id into poll_id from community.polls p
  where p.idempotency_key = p_idempotency_key and p.creator_id = profile.user_id;
  if poll_id is not null then
    return jsonb_build_object('ok', true, 'id', poll_id,
                              'duplicate', true, 'server_now', now());
  end if;

  if not community.check_rate_limit('poll_create', 10, interval '1 day') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited_day');
  end if;

  if p_class_date is not null then
    closes_at := make_timestamptz(
      extract(year from p_class_date)::int,
      extract(month from p_class_date)::int,
      extract(day from p_class_date)::int,
      18, 30, 0, community.campus_timezone()
    );
  else
    closes_at := now() + interval '3 hours';
  end if;
  if closes_at > now() + interval '24 hours' then
    closes_at := now() + interval '24 hours';
  end if;
  if closes_at <= now() then
    closes_at := now() + interval '30 minutes';
  end if;

  begin
    insert into community.polls (
      idempotency_key, creator_id, room, section, subject,
      class_date, start_hour, question, dedup_hour, closes_at
    ) values (
      p_idempotency_key, profile.user_id, room, section, subject,
      p_class_date, p_start_hour, question,
      now() at time zone community.campus_timezone(),
      closes_at
    )
    returning id into poll_id;

    for i in 1..option_count loop
      insert into community.poll_options (poll_id, option_index, label)
      values (poll_id, i - 1, options[i]);
    end loop;
  exception
    when unique_violation then
      select p.id into poll_id from community.polls p
      where p.idempotency_key = p_idempotency_key and p.creator_id = profile.user_id;
      if poll_id is not null then
        return jsonb_build_object('ok', true, 'id', poll_id,
                                  'duplicate', true, 'server_now', now());
      end if;
      return jsonb_build_object('ok', false, 'code', 'duplicate_poll');
  end;

  perform community.record_abuse_event('poll_create');

  return jsonb_build_object('ok', true, 'id', poll_id, 'closes_at', closes_at,
                            'server_now', now());
end;
$$;

revoke execute on function community.create_poll(
  text, text, text, date, smallint, text, jsonb, uuid, bigint) from public, anon;
grant execute on function community.create_poll(
  text, text, text, date, smallint, text, jsonb, uuid, bigint) to authenticated;
