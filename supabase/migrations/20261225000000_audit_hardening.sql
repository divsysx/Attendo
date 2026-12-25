-- ============================================================================
-- 20261225000000_audit_hardening.sql
-- Forward hardening migration for Stage 2 adversarial audit findings:
--   * C3: Disarm live .atid grants (claimed_by and owner_user_id) in
--         retire_reporting_identity before checking destination_not_established;
--         enforce anonymous-only endpoints and live auth.users presence on both
--         sides in approve_identity_transfer and finalize_transfer.
--   * M4: Freeze community writes (identity_frozen) on ALL pending_claim grants
--         in require_profile, including clean claims (replace_claimant = false).
--   * H4 + M4: Expose transfer_armed, transfer_armed_expires_at, and
--         last_claim_abort_reason from my_pending_reports.
--   * L1: Align observations.dedup_hour and polls.dedup_hour with Asia/Kolkata
--         teaching hours, include server_now on idempotent submit_report/create_poll
--         replays, and allow 3 trusted negative verifications (trust_score >= 25)
--         to transition an observation to 'rejected'.
-- ============================================================================

-- ============================================================================
-- [C3] retire_reporting_identity, approve_identity_transfer, finalize_transfer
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

  -- Disarm any live .atid grants held by or claimed by this outgoing anonymous
  -- session BEFORE checking destination_not_established: once the client signs
  -- into a GitHub account (even a brand-new account with no reporter_profiles row),
  -- it discards this anonymous session token.
  update community.reporter_transfer_grants
  set state = 'aborted', aborted_at = now(), abort_reason = 'claimant_retired'
  where claimed_by = uid and state = 'pending_claim';

  update community.reporter_transfer_grants
  set state = 'aborted', aborted_at = now(), abort_reason = 'owner_retired'
  where owner_user_id = uid and state in ('armed', 'pending_claim');

  if not exists (
    select 1 from community.reporter_profiles where user_id = p_destination_user_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'destination_not_established');
  end if;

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

create or replace function community.approve_identity_transfer()
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  uid uuid := auth.uid();
  g community.reporter_transfer_grants%rowtype;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  perform community.retire_stale_grants(uid);

  -- Linked accounts travel via GitHub sign-in, never .atid transfer files.
  if not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
     or exists (
       select 1 from auth.identities i
       where i.user_id = uid and coalesce(i.provider, '') <> 'anonymous'
     ) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'account_linked'
    where owner_user_id = uid and state in ('armed', 'pending_claim');
    return jsonb_build_object('ok', false, 'code', 'account_uses_sign_in');
  end if;

  select * into g
  from community.reporter_transfer_grants
  where owner_user_id = uid and state = 'pending_claim';
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_pending_transfer');
  end if;

  update community.reporter_transfer_grants
  set owner_approved_at = now()
  where id = g.id and state = 'pending_claim'
  returning * into g;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_pending_transfer');
  end if;

  return community.finalize_transfer(g.id);
end;
$$;

revoke execute on function community.approve_identity_transfer() from public, anon;
grant execute on function community.approve_identity_transfer() to authenticated;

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

  -- Guard against deleted claimant auth.users (ON DELETE SET NULL on claimed_by)
  -- so finalize never crashes with 23502/23503 or orphans the owner's profile.
  if claimer is null
     or not exists (
       select 1 from auth.users u
       where u.id = claimer and u.deleted_at is null
     ) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'claimant_gone'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'transfer_aborted');
  end if;

  if not exists (
    select 1 from auth.users u
    where u.id = owner_id and u.deleted_at is null
  ) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'owner_gone'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'transfer_unknown');
  end if;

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

  -- Never move an anonymous reporting identity out of or into a linked account.
  -- (Direct caller JWT anonymity is already enforced in approve_identity_transfer
  -- and claim_reporting_identity; checking auth.identities here covers both parties
  -- regardless of which side triggered finalization.)
  if exists (
    select 1 from auth.identities i
    where i.user_id in (owner_id, claimer)
      and coalesce(i.provider, '') <> 'anonymous'
  ) then
    update community.reporter_transfer_grants
    set state = 'aborted', aborted_at = now(), abort_reason = 'account_linked'
    where id = p_grant_id and state = 'completed';
    return jsonb_build_object('ok', false, 'code', 'account_uses_sign_in');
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

  update community.observations  set reporter_id = claimer where reporter_id = owner_id;
  update community.polls         set creator_id  = claimer where creator_id  = owner_id;
  update community.verifications set user_id     = claimer where user_id     = owner_id;
  update community.poll_votes    set user_id     = claimer where user_id     = owner_id;
  update community.abuse_events  set user_id     = claimer where user_id     = owner_id;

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
-- [M4] require_profile — freeze ALL pending_claim claimants (clean + replace)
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

  -- Retire expired grants before checking freeze so a lapsed claim never
  -- strands a claimant in identity_frozen until they happen to poll status.
  perform community.retire_stale_grants(uid);

  if exists (
    select 1 from community.reporter_transfer_grants
    where claimed_by = uid and state = 'pending_claim'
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

revoke execute on function community.require_profile() from public, anon;
grant execute on function community.require_profile() to authenticated;

-- ============================================================================
-- [H4 + M4] my_pending_reports — armed export state & last_claim_abort_reason
-- ============================================================================

create or replace function community.my_pending_reports()
returns jsonb
language plpgsql
security definer
set search_path = community, public, extensions
as $$
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'code', 'not_authenticated');
  end if;

  perform community.retire_stale_grants(auth.uid());

  return jsonb_build_object(
    'ok', true,
    'server_now', now(),
    'reports', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', o.id,
          'kind', o.kind,
          'status', o.status,
          'room', o.room,
          'section', o.section,
          'subject', o.subject,
          'class_date', o.class_date,
          'start_hour', o.start_hour,
          'note', o.note,
          'created_at', o.created_at,
          'expires_at', o.expires_at,
          'resolved_at', o.resolved_at,
          'observation_type', o.observation_type,
          'event_date', o.event_date,
          'target_start_hour', o.target_start_hour,
          'target_end_hour', o.target_end_hour,
          'withdrawn_at', o.withdrawn_at,
          'withdrawal_kind', o.withdrawal_kind,
          'undo_available_until', o.created_at + community.fresh_undo_window(),
          'verification_count', (
            select count(*) from community.verifications v
            where v.observation_id = o.id and v.verdict = true),
          'dispute_count', (
            select count(*) from community.verifications v
            where v.observation_id = o.id and v.verdict = false)
        ) order by o.created_at desc)
      from community.observations o
      where o.reporter_id = auth.uid()
        and (
          o.expires_at > now() - interval '7 days'
          or (o.status = 'withdrawn' and o.withdrawn_at > now() - interval '30 days')
        )
    ), '[]'::jsonb),
    'transfer_pending', exists (
      select 1 from community.reporter_transfer_grants
      where owner_user_id = auth.uid() and state = 'pending_claim'),
    'transfer_armed', exists (
      select 1 from community.reporter_transfer_grants
      where owner_user_id = auth.uid()
        and state = 'armed'
        and created_at + community.transfer_armed_ttl() > now()),
    'transfer_armed_expires_at', (
      select created_at + community.transfer_armed_ttl()
      from community.reporter_transfer_grants
      where owner_user_id = auth.uid()
        and state = 'armed'
        and created_at + community.transfer_armed_ttl() > now()
      order by created_at desc
      limit 1),
    'superseded', exists (
      select 1 from community.superseded_identities
      where old_user_id = auth.uid()),
    'claim_pending', exists (
      select 1 from community.reporter_transfer_grants
      where claimed_by = auth.uid() and state = 'pending_claim'),
    'claim_replaces_identity', exists (
      select 1 from community.reporter_transfer_grants
      where claimed_by = auth.uid() and state = 'pending_claim' and replace_claimant),
    'transfer_claim_deadline', (
      select claim_deadline from community.reporter_transfer_grants
      where owner_user_id = auth.uid() and state = 'pending_claim'
      order by claim_deadline desc
      limit 1),
    'claim_deadline', (
      select claim_deadline from community.reporter_transfer_grants
      where claimed_by = auth.uid() and state = 'pending_claim'
      order by claim_deadline desc
      limit 1),
    'last_claim_abort_reason', (
      select abort_reason from community.reporter_transfer_grants
      where claimed_by = auth.uid() and state = 'aborted'
      order by aborted_at desc nulls last, created_at desc
      limit 1)
  );
end;
$$;

revoke execute on function community.my_pending_reports() from public, anon;
grant execute on function community.my_pending_reports() to authenticated;

comment on function community.my_pending_reports() is
  'The community home read: pending reports plus transfer/armed state flags, deadlines, and last claim abort reason.';

-- ============================================================================
-- [L1 + H3] IST dedup_hour alignment & reachable trusted 'rejected' status
-- ============================================================================

alter table community.observations
  alter column dedup_hour set default (now() at time zone 'Asia/Kolkata');

alter table community.polls
  alter column dedup_hour set default (now() at time zone 'Asia/Kolkata');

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

create or replace function community.recompute_observation_status(
  p_observation_id uuid
)
returns void
language plpgsql
security definer
set search_path = community, public, extensions
as $$
declare
  obs community.observations;
  positives integer;
  negatives integer;
  distinct_positive_reporters integer;
  trusted_positives integer;  -- verifier trust >= 25
  trusted_negatives integer;  -- verifier trust >= 25
  new_status community.observation_status;
begin
  select * into obs from community.observations o where o.id = p_observation_id;
  if obs.id is null then
    return;
  end if;

  select
    count(*) filter (where v.verdict = true),
    count(*) filter (where v.verdict = false),
    count(distinct v.user_id) filter (where v.verdict = true)
  into positives, negatives, distinct_positive_reporters
  from community.verifications v
  where v.observation_id = p_observation_id;

  select
    count(*) filter (where v.verdict = true),
    count(*) filter (where v.verdict = false)
  into trusted_positives, trusted_negatives
  from community.verifications v
  join community.reporter_profiles p on p.user_id = v.user_id
  where v.observation_id = p_observation_id
    and p.trust_score >= 25;

  -- Monotonic: once confirmed, only disputed/rejected can move it; once
  -- rejected/expired, terminal.
  if obs.status in ('rejected', 'expired') then
    return;
  end if;

  new_status := obs.status;
  if negatives > positives + 5 or (trusted_negatives >= 3 and negatives > positives + 2) then
    new_status := 'rejected';
  elsif negatives > positives + 2 then
    new_status := 'disputed';
  elsif obs.status = 'reported' and distinct_positive_reporters >= 2 then
    new_status := 'corroborated';
  elsif obs.status = 'corroborated' and trusted_positives >= 3 then
    new_status := 'confirmed';
  end if;

  if new_status = obs.status then
    return;
  end if;

  update community.observations
  set status = new_status, resolved_at = case
    when new_status in ('rejected', 'expired') then now()
    else resolved_at
  end
  where id = p_observation_id;

  -- Deterministic reputation deltas, once per transition:
  --   corroborated +2, confirmed +3, disputed -2, rejected -5
  if new_status in ('corroborated', 'confirmed', 'disputed', 'rejected') then
    update community.reporter_profiles
    set trust_score = greatest(-100, least(100,
        trust_score + case new_status
          when 'corroborated' then 2
          when 'confirmed' then 3
          when 'disputed' then -2
          when 'rejected' then -5
        end)),
        corroborated_count = corroborated_count +
          case when new_status in ('corroborated', 'confirmed') then 1 else 0 end,
        disputed_count = disputed_count +
          case when new_status in ('disputed', 'rejected') then 1 else 0 end
    where user_id = obs.reporter_id;

    -- Automatic restriction: trust collapsed or a burst of disputes.
    update community.reporter_profiles
    set restricted_until = now() + interval '7 days'
    where user_id = obs.reporter_id
      and (trust_score <= -50 or disputed_count >= 5);
  end if;
end;
$$;

revoke execute on function community.recompute_observation_status(uuid) from public, anon, authenticated;
