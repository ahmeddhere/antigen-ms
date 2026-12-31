-- Tests for 20261229000021_security_audit_fixes.sql.
-- Run like manager_full_access_test.sql: on its own EMPTY throwaway database with every migration applied,
-- never on the real project. Prints one "PASS ..." line per check and "ALL PASSED" at the end.

\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = notice;

insert into public.locations (id, name, level, parent_id, facility_type) overriding system value values
  (1, 'Region', 'REGION', null, null), (2, 'DCC A', 'DCC', 1, null), (4, 'HF A1', 'FACILITY', 2, 'HF');
insert into public.items (id, name, type, base_unit, pack_unit, pack_size) overriding system value values
  (10, 'Penta', 'ANTIGEN', 'dose', 'vial', 10), (11, 'Syringe', 'ANTIGEN', 'dose', 'vial', 1);
insert into public.item_accessory_rules (antigen_id, accessory_id, qty, per) values (10, 11, 1, 'DOSE');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'region@test.local'),
  ('00000000-0000-0000-0000-0000000000a3', 'dcc@test.local'),
  ('00000000-0000-0000-0000-0000000000a4', 'hf@test.local');
insert into public.profiles (id, email, full_name, role, location_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'region@test.local', 'Region store', 'REGION', 1),
  ('00000000-0000-0000-0000-0000000000a3', 'dcc@test.local', 'DCC A store', 'DCC', 2),
  ('00000000-0000-0000-0000-0000000000a4', 'hf@test.local', 'HF A1 nurse', 'FACILITY', 4);

create function pg_temp.as_user(p_who text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', case p_who
    when 'region' then '00000000-0000-0000-0000-0000000000a1'
    when 'dcc' then '00000000-0000-0000-0000-0000000000a3'
    when 'hf' then '00000000-0000-0000-0000-0000000000a4' end, false)
$$;
create function pg_temp.ok(p_step text, p_cond boolean) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'FAIL %', p_step; end if;
  raise notice 'PASS %', p_step;
end $$;
create function pg_temp.refused(p_step text, p_sql text, p_code text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm <> p_code then raise exception 'FAIL %: expected % got %', p_step, p_code, sqlerrm; end if;
    raise notice 'PASS % (refused %)', p_step, p_code;
    return;
  end;
  raise exception 'FAIL %: expected % but it went through', p_step, p_code;
end $$;
create function pg_temp.qty(p_loc bigint) returns int language sql as $$ select coalesce(sum(qty), 0)::int from public.stock_balance where location_id = p_loc $$;
create function pg_temp.sound() returns boolean language sql as $$ select not exists (select 1 from app.check_invariants()) $$;
-- days in the current month, last month and two months ago
create function pg_temp.d(p_back int) returns date language sql as $$ select (date_trunc('month', app.today()) - make_interval(months => p_back))::date $$;

select pg_temp.as_user('region');
select public.rpc_receive('[{"item_id":10,"lot":"L1","expiry":"2099-01-01","vials":80}]', 'UNICEF') \g /dev/null
insert into public.stock_transactions (ref, type, status, tran_date, to_location_id, created_by)
values ('OP-TEST', 'OPENING', 'POSTED', pg_temp.d(2), 4, auth.uid()); -- there from two months ago, so late usage has stock to take
select app.stock_post((select id from public.stock_transactions where ref = 'OP-TEST'),
  (select jsonb_build_array(jsonb_build_object('location_id', 4, 'batch_id', id, 'qty', 200, 'movement', 'OPENING')) from public.batches where lot = 'L1'));
select pg_temp.ok('fixture: Region 800, HF A1 200', pg_temp.qty(1) = 800 and pg_temp.qty(4) = 200);

-- ---------- 1. closed months ----------
select public.rpc_period_close(app.period_of(pg_temp.d(1)));
select pg_temp.as_user('dcc');
select pg_temp.refused('usage in the closed month', format('select public.rpc_usage_save(%L, 4, %L)', '[{"item_id":10,"good":30}]', pg_temp.d(1)), 'PERIOD_CLOSED');
select pg_temp.refused('usage in an open month before a closed one', format('select public.rpc_usage_save(%L, 4, %L)', '[{"item_id":10,"good":30}]', pg_temp.d(2)), 'PERIOD_CLOSED');
select pg_temp.ok('nothing moved', pg_temp.qty(4) = 200);
select public.rpc_usage_save('[{"item_id":10,"good":30}]', 4, pg_temp.d(0)) \g /dev/null
select pg_temp.ok('usage after the closed month still works', pg_temp.qty(4) = 170);
select pg_temp.as_user('region');
select public.rpc_period_reopen(app.period_of(pg_temp.d(1)), 'test reopen');
select pg_temp.as_user('dcc');
select public.rpc_usage_save('[{"item_id":10,"good":10}]', 4, pg_temp.d(2)) \g /dev/null
select pg_temp.ok('late usage works again after reopening', pg_temp.qty(4) = 160);

-- ---------- 2. deactivated accounts ----------
create function pg_temp.sees() returns jsonb language sql as $$
  select jsonb_build_object('locations', (select count(*) from public.locations), 'items', (select count(*) from public.items),
    'rules', (select count(*) from public.item_accessory_rules), 'batches', (select count(*) from public.batches),
    'periods', (select count(*) from public.periods) , 'profiles', (select count(*) from public.profiles)) $$;
grant execute on function pg_temp.sees() to authenticated;
select pg_temp.as_user('hf');
set role authenticated;
select pg_temp.sees() as active \gset
reset role;
select pg_temp.ok('an active facility user reads all reference data',
  (:'active'::jsonb ->> 'locations')::int = 3 and (:'active'::jsonb ->> 'items')::int = 2 and (:'active'::jsonb ->> 'rules')::int = 1
  and (:'active'::jsonb ->> 'batches')::int = 1 and (:'active'::jsonb ->> 'periods')::int > 0);
update public.profiles set is_active = false where email = 'hf@test.local';
set role authenticated;
select pg_temp.sees() as inactive \gset
reset role;
select pg_temp.ok('a deactivated user reads only their own profile',
  :'inactive'::jsonb = '{"locations":0,"items":0,"rules":0,"batches":0,"periods":0,"profiles":1}');
update public.profiles set is_active = true where email = 'hf@test.local';

-- ---------- 3. differences ----------
-- A transfer of 100 doses that arrived as 80, as the older versions recorded it.
create function pg_temp.short_transfer() returns bigint language plpgsql as $$
declare v_ref text; v_id bigint; v_batch bigint := (select id from public.batches where lot = 'L1');
begin
  v_ref := public.rpc_dispatch(2, jsonb_build_array(jsonb_build_object('batch_id', v_batch, 'vials', 10)));
  select id into v_id from public.stock_transactions where ref = v_ref;
  perform app.stock_repost(v_id, jsonb_build_array(
    jsonb_build_object('location_id', 1, 'batch_id', v_batch, 'qty', -100, 'movement', 'TRANSFER_OUT'),
    jsonb_build_object('location_id', 2, 'batch_id', v_batch, 'qty', 80, 'movement', 'TRANSFER_IN')));
  update public.stock_transaction_lines set received_quantity = 80 where transaction_id = v_id;
  update public.stock_transactions set status = 'RECEIVED_WITH_DIFF' where id = v_id;
  insert into public.transfer_discrepancies (line_id, reason) select id, 'MISSING' from public.stock_transaction_lines where transaction_id = v_id;
  return v_id;
end $$;
create function pg_temp.line(p_txn bigint) returns bigint language sql as $$ select id from public.stock_transaction_lines where transaction_id = p_txn $$;
select pg_temp.as_user('region');

select pg_temp.short_transfer() as x \gset
select public.rpc_txn_delete(:x);
select pg_temp.refused('resolve a difference of a deleted transfer', format('select public.rpc_resolve_discrepancy(%s, %L)', pg_temp.line(:x), 'RETURNED'), 'ALREADY_CANCELLED');
select pg_temp.ok('delete, then resolve: stock as before', pg_temp.qty(1) = 800 and pg_temp.qty(2) = 0 and pg_temp.sound());
select pg_temp.ok('its difference is no longer open', (select resolution from public.transfer_discrepancies where line_id = pg_temp.line(:x)) <> 'PENDING');

select pg_temp.short_transfer() as x \gset
select public.rpc_resolve_discrepancy(pg_temp.line(:x), 'RETURNED');
select pg_temp.ok('resolve still works: 20 doses back at the sender', pg_temp.qty(1) = 720 and pg_temp.qty(2) = 80);
select public.rpc_txn_delete(:x);
select pg_temp.ok('RETURNED, then delete: stock as before', pg_temp.qty(1) = 800 and pg_temp.qty(2) = 0 and pg_temp.sound());

select pg_temp.short_transfer() as x \gset
select public.rpc_resolve_discrepancy(pg_temp.line(:x), 'FOUND');
select public.rpc_cancel(:x, 'test cancel');
select pg_temp.ok('FOUND, then cancel: stock as before', pg_temp.qty(1) = 800 and pg_temp.qty(2) = 0 and pg_temp.sound());

select pg_temp.short_transfer() as x \gset
select public.rpc_resolve_discrepancy(pg_temp.line(:x), 'FOUND');
select public.rpc_transfer_edit(:x, (select jsonb_build_array(jsonb_build_object('batch_id', id, 'vials', 10)) from public.batches where lot = 'L1'));
select pg_temp.ok('FOUND, then edit to 100: exactly 100 moved', pg_temp.qty(1) = 700 and pg_temp.qty(2) = 100 and pg_temp.sound());
select public.rpc_txn_delete(:x);
select pg_temp.ok('and deleting it brings everything back', pg_temp.qty(1) = 800 and pg_temp.qty(2) = 0 and pg_temp.sound());

-- ---------- 4. sign-in email (as the Auth service) ----------
set role supabase_auth_admin;
do $$ begin
  begin
    update auth.users set email = 'new@test.local' where email = 'hf@test.local';
  exception when others then
    if sqlerrm <> 'FORBIDDEN' then raise exception 'FAIL self-service email change: got %', sqlerrm; end if;
    raise notice 'PASS self-service email change (refused FORBIDDEN)';
    return;
  end;
  raise exception 'FAIL self-service email change went through';
end $$;
update auth.users set email = email, updated_at = now() where email = 'hf@test.local';
reset role;
update public.profiles set email = 'new@test.local' where email = 'hf@test.local';
set role supabase_auth_admin;
update auth.users set email = 'new@test.local' where id = '00000000-0000-0000-0000-0000000000a4';
reset role;
select pg_temp.ok('managed change (profile first) goes through', exists (select 1 from auth.users where email = 'new@test.local'));

select pg_temp.ok('internal helpers are not callable by signed-in users',
  not has_function_privilege('authenticated', 'app.undo_differences(bigint)', 'execute')
  and not has_function_privilege('authenticated', 'app.guard_auth_email()', 'execute')
  and not has_function_privilege('anon', 'app.is_active_user()', 'execute'));
\echo ALL PASSED
