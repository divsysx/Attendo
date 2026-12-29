begin;
select plan(3);

select has_column('attendance', 'sessions', 'is_retired', 'sessions preserve retired origin');
select col_not_null('attendance', 'sessions', 'is_retired', 'retired origin is never ambiguous');
select col_default_is('attendance', 'sessions', 'is_retired', 'false', 'legacy inserts default to false');

select * from finish();
rollback;
