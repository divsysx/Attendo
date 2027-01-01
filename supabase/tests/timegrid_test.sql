begin;
select plan(16);

create temp table grid_owner as select gen_random_uuid() as uid, gen_random_uuid() as course;
insert into auth.users (id, email) select uid, uid || '@test.local' from grid_owner;
insert into attendance.courses (id, user_id, name, code, client_updated_at)
select course, uid, 'Data Structures', 'DS', now() from grid_owner;

create function pg_temp.add_pattern(h int, n int) returns void language sql as $$
  insert into attendance.patterns (id, user_id, course_id, day_of_week, start_hour, units,
                                   kind, effective_from, client_updated_at)
  select gen_random_uuid(), uid, course, 1, h, n, 'LECTURE', current_date, now() from grid_owner;
$$;
create function pg_temp.add_session(h int, n int) returns void language sql as $$
  insert into attendance.sessions (id, user_id, course_id, date, start_hour, units_planned,
                                   status, kind, client_updated_at)
  select gen_random_uuid(), uid, course, current_date, h, n, 'SCHEDULED', 'LECTURE', now() from grid_owner;
$$;

select lives_ok(format('select pg_temp.add_pattern(8,%s)', n), format('pattern 8 to %s', 8+n))
from unnest(array[1,2,3,10]) n;
select lives_ok(format('select pg_temp.add_session(8,%s)', n), format('session 8 to %s', 8+n))
from unnest(array[1,2,3,10]) n;
select throws_ok(format('select pg_temp.add_pattern(%s,%s)', h,n), 23514, null,
                 format('reject pattern %s + %s', h,n))
from (values (7,1), (8,0), (8,11), (17,2)) bad(h,n);
select throws_ok(format('select pg_temp.add_session(%s,%s)', h,n), 23514, null,
                 format('reject session %s + %s', h,n))
from (values (7,1), (8,0), (8,11), (17,2)) bad(h,n);
select * from finish();
rollback;
