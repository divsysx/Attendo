-- 20261222120000_cloud_hardening.sql
-- Cloud & Backend Hardening Migration (Areas 2, 3, 4).
--
-- Addresses:
--   * [A3-1] Campus timezone ('Asia/Kolkata', UTC+5:30) across community RPCs:
--            campus_timezone(), campus_today(), claim_expiry(), expiry_for(),
--            submit_report(), and create_poll().
--   * [A3-3] Fix expiry_for() volatility from IMMUTABLE to STABLE; refuse
--            already-expired past-day class_date cleanly with date_out_of_range
--            (instead of tripping obs_expires_after_created CHECK -> HTTP 500)
--            while clamping today's post-20:00 IST class reports to now() + 30m;
--            validate payload->>'new_date' format/range and enforce length caps
--            on section (<= 40) and subject (<= 120) in validate_payload(),
--            submit_report(), and create_poll().
--   * [A4-1] retire_reporting_identity() aborts any pending transfer claim held
--            as claimant (claimed_by = uid) before deleting profile;
--            finalize_transfer() refuses and aborts if either owner or claimer
--            is already in superseded_identities.
--   * [A4-4] require_profile() and claim_reporting_identity() call
--            retire_stale_grants(uid) before freeze/pending checks so an expired
--            replacement grant can never leave a claimant permanently frozen;
--            abort_identity_transfer() allows a claimant to abort their own
--            pending claim; begin_identity_transfer() and
--            claim_reporting_identity() reject non-anonymous (linked account)
--            JWTs with account_uses_sign_in.
--   * [A2-3] Partial semantic index on attendance.courses for active courses
--            per (user_id, semester_id, lower(code)).
--
-- Idempotent: every statement uses create-or-replace or create-index-if-not-exists
-- and explicitly re-affirms execute grants.

-- ============================================================================
-- [A3-1] Campus timezone helpers (internal-only, pinned search_path = '')
-- ============================================================================

create or replace function community.campus_timezone()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'Asia/Kolkata'::text;
$$;

create or replace function community.campus_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (pg_catalog.now() at time zone community.campus_timezone())::date;
$$;

revoke execute on function community.campus_timezone() from public, anon, authenticated;
revoke execute on function community.campus_today() from public, anon, authenticated;

-- ============================================================================
-- [A3-1 / A3-3] Expiry helpers in campus timezone, properly marked STABLE
-- ============================================================================

create or replace function community.claim_expiry(
  p_event_date date,
  p_target_end_hour smallint
)
returns timestamptz
language sql
security definer
set search_path = community, public, extensions
stable
as $$
  select make_timestamptz(
           extract(year from p_event_date)::int,
           extract(month from p_event_date)::int,
           extract(day from p_event_date)::int,
           p_target_end_hour, 0, 0, community.campus_timezone()
         ) + interval '30 minutes';
$$;

revoke execute on function community.claim_expiry(date, smallint) from public, anon, authenticated;

create or replace function community.expiry_for(
  p_kind community.report_kind,
  p_class_date date,
  p_start_hour smallint
)
returns timestamptz
language plpgsql
security definer
set search_path = community, public, extensions
stable
as $$
begin
  -- Class-bound observations expire at 20:00 campus time (teaching day ends 18:00 + 2h grace).
  if p_class_date is not null then
    return make_timestamptz(
      extract(year from p_class_date)::int,
      extract(month from p_class_date)::int,
      extract(day from p_class_date)::int,
      20, 0, 0, community.campus_timezone()
    );
  end if;
  -- Room-state observations with no date: 3h lifetime from server now().
  return now() + interval '3 hours';
end;
$$;

revoke execute on function community.expiry_for(community.report_kind, date, smallint) from public, anon, authenticated;

-- ============================================================================
-- [A3-3] Payload validation: new_date format/window & payload section/subject caps
-- ============================================================================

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
      return 'new_start_hour must be an integer between 9 and 17';
    end if;
    new_hour := (p_payload->>'new_start_hour')::smallint;
    if new_hour not between 9 and 17 then
      return 'new_start_hour must be between 9 and 17';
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

-- ============================================================================
-- [A3-1 / A3-3] submit_report — IST campus calendar & safe expiry handling
-- ============================================================================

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

  -- Parse and normalise the kind.
  begin
    kind := p_kind::community.report_kind;
  exception when invalid_text_representation then
    return jsonb_build_object('ok', false, 'code', 'invalid_kind');
  end;

  -- Parse and normalise observation type.
  begin
    obs_type := coalesce(p_observation_type, 'present')::community.observation_type;
  exception when invalid_text_representation then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload',
                              'message', 'unknown observation type');
  end;
  if p_observation_type is null and p_class_date is not null then
    obs_type := 'historical';
  end if;

  -- Normalise free text: trim; blank -> null.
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

  -- Clamp client-supplied date to campus today +/- 1 day.
  if p_class_date is not null and p_class_date not between
      server_today - 1 and server_today + 1 then
    return jsonb_build_object('ok', false, 'code', 'date_out_of_range');
  end if;
  class_date := p_class_date;

  if p_start_hour is not null and p_start_hour not between 9 and 17 then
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
    if target_start_hour is null or target_start_hour not between 9 and 17 then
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
    -- Prevent obs_expires_after_created CHECK violation:
    --   * Past-day reports whose expiry has already elapsed are cleanly refused.
    --   * Same-day (or tomorrow) class reports filed after 20:00 IST get a 30m floor.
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

  select id into observation_id
  from community.observations
  where idempotency_key = p_idempotency_key and reporter_id = profile.user_id;
  if observation_id is not null then
    return jsonb_build_object('ok', true, 'id', observation_id, 'duplicate', true);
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
      class_date, start_hour, payload, note, expires_at,
      observation_type, event_date, target_start_hour, target_end_hour
    ) values (
      p_idempotency_key, profile.user_id, kind, room, section, subject,
      class_date, p_start_hour, payload, note, expires_at,
      obs_type, event_date, target_start_hour,
      case when obs_type = 'future' then target_end_hour end
    )
    returning id into observation_id;
  exception
    when unique_violation then
      select id into observation_id
      from community.observations
      where idempotency_key = p_idempotency_key and reporter_id = profile.user_id;
      if observation_id is not null then
        return jsonb_build_object('ok', true, 'id', observation_id, 'duplicate', true);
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

-- ============================================================================
-- [A3-1 / A3-3] create_poll — IST campus calendar & section/subject bounds
-- ============================================================================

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

  if p_start_hour is not null and p_start_hour not between 9 and 17 then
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

  select id into poll_id from community.polls
  where idempotency_key = p_idempotency_key and creator_id = profile.user_id;
  if poll_id is not null then
    return jsonb_build_object('ok', true, 'id', poll_id, 'duplicate', true);
  end if;

  if not community.check_rate_limit('poll_create', 10, interval '1 day') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited_day');
  end if;

  -- closes_at: 18:30 campus time for class-bound polls (30m after 18:00 teaching end),
  -- capped at 24h from now and floored at 30m from now.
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
      class_date, start_hour, question, closes_at
    ) values (
      p_idempotency_key, profile.user_id, room, section, subject,
      p_class_date, p_start_hour, question, closes_at
    )
    returning id into poll_id;

    for i in 1..option_count loop
      insert into community.poll_options (poll_id, option_index, label)
      values (poll_id, i - 1, options[i]);
    end loop;
  exception
    when unique_violation then
      select id into poll_id from community.polls
      where idempotency_key = p_idempotency_key and creator_id = profile.user_id;
      if poll_id is not null then
        return jsonb_build_object('ok', true, 'id', poll_id, 'duplicate', true);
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

-- ============================================================================
-- [A4-1] retire_reporting_identity & finalize_transfer — close claimant-retire hole
-- ============================================================================

create or replace function community.retire_reporting_identity(
  p_destination_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_authenticated');
  end if;

  if not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', 'not_anonymous');
  end if;

  if exists (select 1 from community.superseded_identities where old_user_id = uid) then
    return jsonb_build_object('ok', true, 'code', 'already_retired');
  end if;

  if p_destination_user_id is null or p_destination_user_id = uid then
    return jsonb_build_object('ok', false, 'code', 'invalid_destination');
  end if;
  if not exists (
    select 1 from community.reporter_profiles where user_id = p_destination_user_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'destination_not_established');
  end if;

  -- Abort any pending transfer claim this temporary identity held as claimant,
  -- so the original owner cannot later approve and transfer into a tombstoned uid.
  update community.reporter_transfer_grants
  set state = 'aborted', aborted_at = now(), abort_reason = 'claimant_retired'
  where claimed_by = uid and state = 'pending_claim';

  delete from community.reporter_transfer_grants where owner_user_id = uid;
  delete from community.reporter_profiles where user_id = uid;
  insert into community.superseded_identities (old_user_id)
  values (uid)
  on conflict (old_user_id) do nothing;

  return jsonb_build_object('ok', true, 'code', 'retired', 'server_now', now());
end;
$$;

revoke execute on function community.retire_reporting_identity(uuid) from public, anon;
grant execute on function community.retire_reporting_identity(uuid) to authenticated;

create or replace function community.finalize_transfer(p_grant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  g         community.reporter_transfer_grants%rowtype;
  owner_id  uuid;
  claimer   uuid;
begin
  update community.reporter_transfer_grants
  set state = 'completed', completed_at = now()
  where id = p_grant_id
    and state = 'pending_claim'
    and (owner_approved_at is not null or claim_deadline <= now())
  returning * into g;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'transfer_not_ready');
  end if;
  owner_id := g.owner_user_id;
  claimer  := g.claimed_by;

  -- Defense in depth: never move an identity out of or into a tombstoned uid.
  if exists (
    select 1 from community.superseded_identities
    where old_user_id in (owner_id, claimer)
  ) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'party_superseded'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'transfer_aborted');
  end if;

  if not exists (select 1 from community.reporter_profiles where user_id = owner_id) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'owner_gone'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'transfer_unknown');
  end if;

  if g.replace_claimant then
    delete from community.reporter_transfer_grants where owner_user_id = claimer;
    delete from community.reporter_profiles where user_id = claimer;
  elsif exists (select 1 from community.reporter_profiles where user_id = claimer) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'claimant_not_fresh'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'identity_not_fresh');
  end if;

  insert into community.reporter_profiles (
    user_id, created_at, trust_score, report_count,
    corroborated_count, disputed_count, restricted_until
  )
  select claimer, created_at, trust_score, report_count,
         corroborated_count, disputed_count, restricted_until
  from community.reporter_profiles
  where user_id = owner_id;

  update community.observations set reporter_id = claimer where reporter_id = owner_id;
  update community.polls       set creator_id = claimer where creator_id = owner_id;
  update community.verifications set user_id   = claimer where user_id   = owner_id;
  update community.poll_votes    set user_id   = claimer where user_id   = owner_id;
  update community.abuse_events  set user_id   = claimer where user_id   = owner_id;

  delete from community.reporter_profiles where user_id = owner_id;

  insert into community.superseded_identities (old_user_id)
  values (owner_id)
  on conflict (old_user_id) do nothing;

  insert into community.abuse_events (user_id, action) values (claimer, 'transfer');

  return jsonb_build_object('ok', true, 'state', 'completed',
                            'replaced', g.replace_claimant, 'server_now', now());
end;
$$;

revoke execute on function community.finalize_transfer(uuid) from public, anon, authenticated;

-- ============================================================================
-- [A4-4] require_profile, begin/claim/abort transfer hardening
-- ============================================================================

create or replace function community.require_profile()
returns community.reporter_profiles
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
  profile community.reporter_profiles;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if exists (select 1 from community.superseded_identities where old_user_id = uid) then
    raise exception 'identity_superseded' using errcode = '28000';
  end if;

  -- Retire expired grants before checking freeze so a lapsed replacement claim
  -- never strands a claimant in identity_frozen until they happen to poll status.
  perform community.retire_stale_grants(uid);

  if exists (
    select 1 from community.reporter_transfer_grants
    where claimed_by = uid and state = 'pending_claim' and replace_claimant
  ) then
    raise exception 'identity_frozen' using errcode = '28000';
  end if;

  insert into community.reporter_profiles (user_id)
  values (uid)
  on conflict (user_id) do update set user_id = excluded.user_id
  returning * into profile;

  perform community.cancel_pending_transfer_if_any();

  return profile;
end;
$$;

-- Preserves 0003/phase4_rest_adversarial.mjs contract: require_profile stays granted to authenticated.
revoke execute on function community.require_profile() from public, anon;
grant execute on function community.require_profile() to authenticated;

create or replace function community.begin_identity_transfer()
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
  profile community.reporter_profiles;
  code text;
  code_hash text;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Linked accounts travel via GitHub sign-in, never .atid transfer files.
  if not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', 'account_uses_sign_in');
  end if;

  if exists (select 1 from community.superseded_identities where old_user_id = uid) then
    raise exception 'identity_superseded' using errcode = '28000';
  end if;

  select * into profile from community.reporter_profiles where user_id = uid;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'nothing_to_transfer');
  end if;

  perform community.retire_stale_grants(uid);

  if exists (
    select 1 from community.reporter_transfer_grants
    where owner_user_id = uid and state in ('armed', 'pending_claim')
  ) then
    return jsonb_build_object('ok', false, 'code', 'transfer_already_pending');
  end if;

  if not community.check_rate_limit('transfer', 3, interval '1 day') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;

  code := replace(translate(encode(gen_random_bytes(32), 'base64'), '+/', '-_'), '=', '');
  code_hash := encode(sha256(convert_to(code, 'UTF8')), 'hex');

  insert into community.reporter_transfer_grants (owner_user_id, code_hash)
  values (uid, code_hash);

  perform community.record_abuse_event('transfer');

  return jsonb_build_object(
    'ok', true,
    'code', code,
    'expires_at', now() + community.transfer_armed_ttl(),
    'server_now', now()
  );
end;
$$;

revoke execute on function community.begin_identity_transfer() from public, anon;
grant execute on function community.begin_identity_transfer() to authenticated;

create or replace function community.claim_reporting_identity(
  p_transfer_code text,
  p_replace_claimant boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
  replace boolean := coalesce(p_replace_claimant, false);
  g community.reporter_transfer_grants%rowtype;
  deadline timestamptz;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  -- Linked accounts travel via GitHub sign-in, never .atid transfer files.
  if not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', 'account_uses_sign_in');
  end if;

  if p_transfer_code is null
     or char_length(p_transfer_code) not between 40 and 128
     or p_transfer_code ~ '[^A-Za-z0-9_-]' then
    return jsonb_build_object('ok', false, 'code', 'invalid_code');
  end if;

  select * into g
  from community.reporter_transfer_grants
  where code_hash = encode(sha256(convert_to(p_transfer_code, 'UTF8')), 'hex');
  if not found then
    return jsonb_build_object('ok', false, 'code', 'transfer_unknown');
  end if;

  if g.state = 'completed' then
    return jsonb_build_object('ok', false, 'code', 'transfer_used');
  end if;

  if g.state = 'aborted' then
    return jsonb_build_object('ok', false, 'code', 'transfer_aborted');
  end if;

  if g.state = 'armed' then
    if g.created_at + community.transfer_armed_ttl() < now() then
      update community.reporter_transfer_grants
      set state = 'aborted', aborted_at = now(), abort_reason = 'expired'
      where id = g.id and state = 'armed';
      return jsonb_build_object('ok', false, 'code', 'transfer_expired');
    end if;

    if g.owner_user_id = uid then
      update community.reporter_transfer_grants
      set state = 'aborted', aborted_at = now(), abort_reason = 'owner_self_claim'
      where id = g.id and state = 'armed';
      return jsonb_build_object('ok', false, 'code', 'transfer_self');
    end if;

    if exists (select 1 from community.superseded_identities where old_user_id = uid) then
      return jsonb_build_object('ok', false, 'code', 'identity_not_fresh');
    end if;

    -- Retire any expired grant this claimant previously held before checking
    -- whether they currently have a live pending claim.
    perform community.retire_stale_grants(uid);

    if exists (
      select 1 from community.reporter_transfer_grants
      where claimed_by = uid and state = 'pending_claim'
    ) then
      return jsonb_build_object('ok', false, 'code', 'transfer_in_progress');
    end if;

    if exists (select 1 from community.reporter_profiles where user_id = uid) then
      if not replace then
        return jsonb_build_object('ok', false, 'code', 'identity_not_fresh');
      end if;
    elsif replace then
      return jsonb_build_object('ok', false, 'code', 'nothing_to_replace');
    end if;

    begin
      update community.reporter_transfer_grants
      set state = 'pending_claim',
          claimed_by = uid,
          claimed_at = now(),
          claim_deadline = now() + community.transfer_veto_window(),
          replace_claimant = replace
      where id = g.id and state = 'armed'
      returning claim_deadline into deadline;
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'code', 'transfer_in_progress');
    end;
    if not found then
      select * into g from community.reporter_transfer_grants where id = g.id;
      if g.state = 'pending_claim' and g.claimed_by = uid then
        return jsonb_build_object('ok', true, 'state', 'pending_claim',
                                  'claim_deadline', g.claim_deadline,
                                  'replace_claimant', g.replace_claimant,
                                  'server_now', now());
      end if;
      return jsonb_build_object('ok', false, 'code', 'transfer_in_progress');
    end if;

    return jsonb_build_object('ok', true, 'state', 'pending_claim',
                              'claim_deadline', deadline,
                              'replace_claimant', replace,
                              'server_now', now());
  end if;

  -- state = 'pending_claim'
  if g.owner_user_id = uid then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'owner_self_claim'
    where id = g.id and state = 'pending_claim';
    return jsonb_build_object('ok', false, 'code', 'transfer_self');
  end if;

  if g.claimed_by is distinct from uid then
    return jsonb_build_object('ok', false, 'code', 'transfer_in_progress');
  end if;

  if g.claim_deadline + community.transfer_veto_window() < now() then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'expired'
    where id = g.id and state = 'pending_claim';
    return jsonb_build_object('ok', false, 'code', 'transfer_expired');
  end if;

  if g.owner_approved_at is not null or g.claim_deadline <= now() then
    return community.finalize_transfer(g.id);
  end if;

  return jsonb_build_object('ok', true, 'state', 'pending_claim',
                            'claim_deadline', g.claim_deadline,
                            'replace_claimant', g.replace_claimant,
                            'server_now', now());
end;
$$;

revoke execute on function community.claim_reporting_identity(text, boolean) from public, anon;
grant execute on function community.claim_reporting_identity(text, boolean) to authenticated;

create or replace function community.abort_identity_transfer()
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  perform community.retire_stale_grants(uid);

  -- Either party may abort: the owner cancels an armed/pending outgoing grant,
  -- or a claimant cancels their own pending claim (unfreezing a replacement
  -- claimant immediately).
  update community.reporter_transfer_grants
  set state = 'aborted',
      aborted_at = now(),
      abort_reason = case when owner_user_id = uid then 'owner_aborted'
                          else 'claimant_aborted' end
  where (owner_user_id = uid and state in ('armed', 'pending_claim'))
     or (claimed_by = uid and state = 'pending_claim');
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_pending_transfer');
  end if;

  return jsonb_build_object('ok', true, 'state', 'aborted', 'server_now', now());
end;
$$;

revoke execute on function community.abort_identity_transfer() from public, anon;
grant execute on function community.abort_identity_transfer() to authenticated;

-- ============================================================================
-- [A2-3] Partial semantic index on attendance.courses
-- ============================================================================

create index if not exists courses_active_semantic_idx
  on attendance.courses (user_id, semester_id, lower(code))
  where deleted_at is null;
