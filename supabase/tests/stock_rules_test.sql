-- Tests for 20261231000022_stock_rules.sql.
-- Run like manager_full_access_test.sql: on its own EMPTY throwaway database with every migration applied,
-- never on the real project. Prints one "PASS ..." line per check and "ALL PASSED" at the end.

\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = notice;

insert into public.locations (id, name, level, parent_id, facility_type) overriding system value values
  (1, 'Region', 'REGION', null, null), (2, 'DCC A', 'DCC', 1, null), (3, 'DCC B', 'DCC', 1, null), (4, 'HF A1', 'FACILITY', 2, 'HF');
insert into public.items (id, name, type, base_unit, pack_unit, pack_size) overriding system value values
  (10, 'Penta', 'ANTIGEN', 'dose', 'vial', 10), (11, 'BCG', 'ANTIGEN', 'dose', 'vial', 20), (12, 'Never used', 'ANTIGEN', 'dose', 'vial', 10);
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
create function pg_temp.lot(p_lot text) returns bigint language sql as $$ select id from public.batches where lot = p_lot $$;
create function pg_temp.has(p_loc bigint, p_lot text) returns int language sql as $$
  select coalesce((select qty from public.stock_balance where location_id = p_loc and batch_id = pg_temp.lot(p_lot)), 0) $$;
create function pg_temp.txn(p_ref text) returns bigint language sql as $$ select id from public.stock_transactions where ref = p_ref $$;
-- opening stock of a lot at a place, some days ago
create function pg_temp.open(p_loc bigint, p_lot text, p_qty int, p_days int) returns void language plpgsql as $$
declare v_id bigint;
begin
  insert into public.stock_transactions (ref, type, status, tran_date, to_location_id, created_by)
  values (app.new_ref('OP'), 'OPENING', 'POSTED', app.today() - p_days, p_loc, auth.uid()) returning id into v_id;
  perform app.stock_post(v_id, jsonb_build_array(jsonb_build_object('location_id', p_loc, 'batch_id', pg_temp.lot(p_lot), 'qty', p_qty, 'movement', 'OPENING')));
end $$;
create function pg_temp.vials(p_lot text, p_n int) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot(p_lot), 'vials', p_n)) $$;

select pg_temp.as_user('region');
insert into public.batches (item_id, lot, expiry) values
  (10, 'OLD', app.today() - 5), (10, 'TODAY', app.today()), (10, 'NEW', app.today() + 400), (10, 'LATER', app.today() + 500),
  (11, 'B1', app.today() + 400);
select pg_temp.open(4, 'OLD', 100, 20);
select pg_temp.open(4, 'NEW', 80, 3);
select pg_temp.open(1, 'NEW', 1000, 20);
select pg_temp.open(1, 'TODAY', 100, 20);
select pg_temp.open(1, 'OLD', 100, 20);
select pg_temp.open(1, 'B1', 400, 20);

-- ---------- 1. usage and expiry ----------
select pg_temp.as_user('hf');
select pg_temp.refused('160 given with 80 in date', 'select public.rpc_usage_save(''[{"item_id":10,"good":160}]'')', 'INSUFFICIENT_STOCK');
select pg_temp.refused('90 broken with 80 in date', 'select public.rpc_usage_save(''[{"item_id":10,"waste_broken":90}]'')', 'INSUFFICIENT_STOCK');
select pg_temp.refused('110 expired with 100 expired', 'select public.rpc_usage_save(''[{"item_id":10,"waste_expired":110}]'')', 'NOT_ENOUGH_EXPIRED');
select pg_temp.refused('an empty entry', 'select public.rpc_usage_save(''[]'')', 'NO_LINES');
select pg_temp.refused('an entry of zeros', 'select public.rpc_usage_save(''[{"item_id":10,"good":0}]'')', 'NO_LINES');
select public.rpc_usage_save('[{"item_id":10,"good":20,"waste_open_vial":3,"waste_vvm":7,"waste_expired":10}]') as u1 \gset
select pg_temp.ok('expired waste left the expired lot, the rest the good lot', pg_temp.has(4, 'OLD') = 90 and pg_temp.has(4, 'NEW') = 50);
select public.rpc_usage_edit(pg_temp.txn(:'u1'), '[{"item_id":10,"good":80,"waste_expired":100}]');
select pg_temp.ok('a correction can use everything it gave back', pg_temp.has(4, 'OLD') = 0 and pg_temp.has(4, 'NEW') = 0);
select pg_temp.as_user('region');
select public.rpc_txn_delete(pg_temp.txn(:'u1'));
select pg_temp.ok('usage deleted: both lots back', pg_temp.has(4, 'OLD') = 100 and pg_temp.has(4, 'NEW') = 80);

-- ---------- 2. past days ----------
select pg_temp.as_user('dcc');
select pg_temp.refused('late usage before the stock arrived', format('select public.rpc_usage_save(%L, 4, %L)', '[{"item_id":10,"good":10}]', app.today() - 4), 'NOT_IN_STOCK_THEN');
select public.rpc_usage_save('[{"item_id":10,"good":70}]', 4, app.today() - 2) \g /dev/null
select pg_temp.refused('late usage of stock a later day already used', format('select public.rpc_usage_save(%L, 4, %L)', '[{"item_id":10,"good":20}]', app.today() - 3), 'INSUFFICIENT_STOCK');
select public.rpc_usage_save('[{"item_id":10,"good":10}]', 4, app.today() - 3) \g /dev/null
select pg_temp.ok('late usage with stock on that day', pg_temp.has(4, 'NEW') = 0);
select public.rpc_usage_save('[{"item_id":10,"good":30}]', 4, app.today() - 10) as u2 \gset
select pg_temp.ok('a lot in date on the day can be used on that day', pg_temp.has(4, 'OLD') = 70);
select pg_temp.as_user('region');
select pg_temp.open(4, 'NEW', 200, 0);
select pg_temp.refused('delete old stock that was used before the next delivery',
  format('select public.rpc_txn_delete(%s)', (select g.transaction_id from public.stock_ledger g where g.location_id = 4 and g.batch_id = pg_temp.lot('NEW') and g.qty = 80 and g.movement = 'OPENING')),
  'NOT_IN_STOCK_THEN');
select pg_temp.ok('no day in the past is below zero', not exists (
  select 1 from (select sum(sum(qty)) over (partition by location_id, batch_id order by tran_date) as bal
                 from public.stock_ledger group by location_id, batch_id, tran_date) d where bal < 0));

-- ---------- 3. sending ----------
select pg_temp.refused('send a lot that expires today', format('select public.rpc_dispatch(2, %L)', pg_temp.vials('TODAY', 1)), 'LOT_EXPIRED_SEND');
select public.rpc_dispatch(2, pg_temp.vials('NEW', 10), null, null, '11111111-1111-1111-1111-111111111111') as s1 \gset
select public.rpc_dispatch(2, pg_temp.vials('NEW', 10), null, null, '11111111-1111-1111-1111-111111111111') as s2 \gset
select pg_temp.ok('the same send twice moves stock once and gives the same number', :'s1' = :'s2' and pg_temp.has(2, 'NEW') = 100 and pg_temp.has(1, 'NEW') = 900);
select pg_temp.refused('the same send with another amount', format('select public.rpc_dispatch(2, %L, null, null, %L)', pg_temp.vials('NEW', 11), '11111111-1111-1111-1111-111111111111'), 'ALREADY_SENT');
select public.rpc_dispatch(3, pg_temp.vials('NEW', 10), null, null, '11111111-1111-1111-1111-111111111111') \g /dev/null
select pg_temp.ok('the same batch to another place is its own send', pg_temp.has(3, 'NEW') = 100);
select public.rpc_txn_delete(pg_temp.txn(:'s1'));
select public.rpc_dispatch(2, pg_temp.vials('NEW', 10), null, null, '11111111-1111-1111-1111-111111111111') as s3 \gset
select pg_temp.ok('after deleting it, it can be sent again', :'s3' <> :'s1' and pg_temp.has(2, 'NEW') = 100);
select public.rpc_dispatch(2, pg_temp.vials('B1', 5)) \g /dev/null

select pg_temp.as_user('hf');
select public.rpc_request_create('[{"item_id":10,"vials":5}]') as rq \gset
select id as rq_id from public.stock_requests where ref = :'rq' \gset
select pg_temp.as_user('dcc');
select public.rpc_request_decide(:rq_id, '[{"item_id":10,"vials":2}]') \g /dev/null
select pg_temp.refused('3 vials against 2 approved', format('select public.rpc_dispatch(4, %L, %s)', pg_temp.vials('NEW', 3), :rq_id), 'OVER_APPROVED');
select pg_temp.refused('a vaccine nobody asked for', format('select public.rpc_dispatch(4, %L, %s)', pg_temp.vials('NEW', 2) || pg_temp.vials('B1', 1), :rq_id), 'OVER_APPROVED');
select public.rpc_dispatch(4, pg_temp.vials('NEW', 2), :rq_id) as s4 \gset
select pg_temp.ok('the approved 2 vials go out', (select status from public.stock_requests where id = :rq_id) = 'DISPATCHED' and pg_temp.has(2, 'NEW') = 80);

-- ---------- 4. edits ----------
select pg_temp.as_user('region');
select pg_temp.refused('move a transfer to a place not under the sender', format('select public.rpc_transfer_edit(%s, %L, 4)', pg_temp.txn(:'s3'), pg_temp.vials('NEW', 8)), 'NOT_YOUR_CHILD');
select pg_temp.refused('add an expired lot to a transfer', format('select public.rpc_transfer_edit(%s, %L)', pg_temp.txn(:'s3'), pg_temp.vials('NEW', 10) || pg_temp.vials('OLD', 1)), 'LOT_EXPIRED_SEND');
select public.rpc_transfer_edit(pg_temp.txn(:'s4'), pg_temp.vials('NEW', 1));
select pg_temp.ok('the request shows what was really sent', (select approved_vials from public.stock_request_lines where request_id = :rq_id) = 1);
select public.rpc_receive(jsonb_build_array(jsonb_build_object('item_id', 10, 'lot', 'R1', 'expiry', app.today() + 90, 'vials', 5)), 'UNICEF') as r1 \gset
select pg_temp.refused('change a receipt to an expired lot', format('select public.rpc_receive_edit(%s, %L)', pg_temp.txn(:'r1'),
  jsonb_build_array(jsonb_build_object('item_id', 10, 'lot', 'R0', 'expiry', app.today(), 'vials', 5))), 'EXPIRY_PAST');
select public.rpc_receive_edit(pg_temp.txn(:'r1'), jsonb_build_array(jsonb_build_object('item_id', 10, 'lot', 'R1', 'expiry', app.today() + 90, 'vials', 6)));
select pg_temp.ok('a normal receipt edit still works', pg_temp.has(1, 'R1') = 60);

-- ---------- 5. cancel ----------
select public.rpc_cancel(pg_temp.txn(:'s4'), 'test');
select pg_temp.ok('cancelling reopens the request', (select status from public.stock_requests where id = :rq_id) = 'PENDING'
  and (select approved_vials from public.stock_request_lines where request_id = :rq_id) is null);

-- ---------- 6. items ----------
select pg_temp.refused('make a used item inactive', 'select public.rpc_item_save(10, ''Penta'', ''ANTIGEN'', null, ''dose'', ''vial'', 10, 0, false)', 'ITEM_USED');
select public.rpc_item_save(10, 'Penta 1', 'ANTIGEN', null, 'dose', 'vial', 10) \g /dev/null
select public.rpc_item_save(12, 'Never used', 'ANTIGEN', null, 'dose', 'vial', 10, 0, false) \g /dev/null
select pg_temp.ok('a used item can be renamed; an unused one can be inactive',
  (select name = 'Penta 1' and is_active from public.items where id = 10) and not (select is_active from public.items where id = 12));

-- ---------- final ----------
select pg_temp.ok('helpers are not callable by signed-in users',
  not has_function_privilege('authenticated', 'app.usage_take(bigint, bigint, bigint, int, public.movement, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'app.guard_past(jsonb, date)', 'execute')
  and not has_function_privilege('authenticated', 'app.free_on(bigint, bigint, date)', 'execute'));
select pg_temp.ok('ledger equals balances everywhere', not exists (select 1 from app.check_invariants()));
\echo ALL PASSED
