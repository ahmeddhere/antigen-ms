-- Stock rules from the December 2026 investigation.
--
-- A lot counts as expired ON its expiry date, everywhere (receiving and wastage already worked this way).
-- 1. Usage: expired waste comes only from expired lots; everything else only from lots in date.
-- 2. A past day never goes below zero: late usage takes only stock that was there on that day, and an old
--    document cannot be edited or deleted when its stock was used before the next delivery.
-- 3. Sending: not more than was approved, and the same send twice (lost reply, tried again) counts once.
-- 4. Editing a transfer or receipt follows the same rules as making one.
-- 5. Cancelling a sent request reopens it, as deleting already did.
-- 6. An item that has been used stays active.

-- ---------- helpers ----------
-- what could be taken from a lot on a day without any later day going below zero
create function app.free_on(p_location bigint, p_batch bigint, p_date date) returns int
language sql stable security definer
set search_path = ''
as $$
  select least(
    (select coalesce(sum(qty), 0) from public.stock_ledger
     where location_id = p_location and batch_id = p_batch and tran_date <= p_date),
    (select min(d.bal) from (
       select tran_date, sum(sum(qty)) over (order by tran_date) as bal
       from public.stock_ledger where location_id = p_location and batch_id = p_batch
       group by tran_date) d
     where d.tran_date > p_date))::int
$$;

-- p_pairs: [{location_id, batch_id}] that just lost stock on p_date
create function app.guard_past(p_pairs jsonb, p_date date) returns void
language plpgsql stable security definer
set search_path = ''
as $$
declare
  m record;
begin
  if p_date >= app.today() then return; end if;
  for m in
    select (x ->> 'location_id')::bigint as loc, (x ->> 'batch_id')::bigint as bat
    from jsonb_array_elements(coalesce(p_pairs, '[]'::jsonb)) x
  loop
    if app.free_on(m.loc, m.bat, p_date) < 0 then
      perform app.err('NOT_IN_STOCK_THEN', json_build_object('location_id', m.loc, 'batch_id', m.bat)::text);
    end if;
  end loop;
end $$;

-- takes one item from a place, first expiry first: from expired lots, or from lots in date on that day
create function app.usage_take(p_txn bigint, p_location bigint, p_item bigint, p_need int, p_movement public.movement, p_expired boolean)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_date date;
  r record;
  v_left int := p_need;
  v_take int;
  v_now int := 0;
  v_moves jsonb := '[]'::jsonb;
begin
  if p_need <= 0 then return; end if;
  select tran_date into v_date from public.stock_transactions where id = p_txn;
  -- lock the item's balances at this place in a fixed order first
  perform 1 from public.stock_balance sb join public.batches b on b.id = sb.batch_id
  where sb.location_id = p_location and b.item_id = p_item
  order by sb.batch_id
  for update of sb;

  for r in
    select sb.batch_id, sb.qty
    from public.stock_balance sb join public.batches b on b.id = sb.batch_id
    where sb.location_id = p_location and b.item_id = p_item and sb.qty > 0 and (b.expiry <= v_date) = p_expired
    order by b.expiry, b.id
  loop
    v_now := v_now + r.qty;
    continue when v_left <= 0;
    v_take := least(v_left, r.qty);
    if v_date < app.today() then v_take := least(v_take, app.free_on(p_location, r.batch_id, v_date)); end if;
    continue when v_take <= 0;
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', p_location, 'batch_id', r.batch_id, 'qty', -v_take, 'movement', p_movement));
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    perform app.err(
      case when p_expired and v_now < p_need then 'NOT_ENOUGH_EXPIRED'
           when v_date < app.today() and v_now >= p_need then 'NOT_IN_STOCK_THEN'
           else 'INSUFFICIENT_STOCK' end,
      json_build_object('location_id', p_location, 'item_id', p_item, 'short', v_left)::text);
  end if;
  perform app.stock_post(p_txn, v_moves);
end $$;

-- ---------- posting ----------

create or replace function app.stock_post(p_txn bigint, p_moves jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_date date;
  m record;
  v_cur int;
begin
  select tran_date into v_date from public.stock_transactions where id = p_txn;
  if v_date is null then
    perform app.err('NOT_FOUND', 'transaction');
  end if;
  perform app.ensure_period_open(v_date);

  for m in
    select (x ->> 'location_id')::bigint as loc,
           (x ->> 'batch_id')::bigint as bat,
           (x ->> 'movement')::public.movement as mv,
           sum((x ->> 'qty')::int)::int as q
    from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
    group by 1, 2, 3
    having sum((x ->> 'qty')::int) <> 0
    order by 1, 2, 3
  loop
    insert into public.stock_balance (location_id, batch_id, qty) values (m.loc, m.bat, 0) on conflict do nothing;
    select qty into v_cur from public.stock_balance where location_id = m.loc and batch_id = m.bat for update;
    if v_cur + m.q < 0 then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', m.loc, 'batch_id', m.bat, 'available', v_cur, 'requested', -m.q)::text);
    end if;
    update public.stock_balance set qty = v_cur + m.q where location_id = m.loc and batch_id = m.bat;
    insert into public.stock_ledger (transaction_id, location_id, batch_id, qty, movement, tran_date)
    values (p_txn, m.loc, m.bat, m.q, m.mv, v_date);
  end loop;
  perform app.guard_past((
    select jsonb_agg(jsonb_build_object('location_id', s.loc, 'batch_id', s.bat)) from (
      select x ->> 'location_id' as loc, x ->> 'batch_id' as bat
      from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
      group by 1, 2 having sum((x ->> 'qty')::int) < 0) s), v_date);
end $$;

create or replace function app.stock_repost(p_txn bigint, p_moves jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_date date;
  m record;
  v_cur int;
  v_down jsonb;
begin
  select tran_date into v_date from public.stock_transactions where id = p_txn;
  if v_date is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  perform app.ensure_period_open(v_date);

  -- the lots that lose stock by this change, checked once everything is posted
  select jsonb_agg(jsonb_build_object('location_id', s.loc, 'batch_id', s.bat)) into v_down from (
    select loc, bat from (
      select location_id as loc, batch_id as bat, -qty as q from public.stock_ledger where transaction_id = p_txn
      union all
      select (x ->> 'location_id')::bigint, (x ->> 'batch_id')::bigint, (x ->> 'qty')::int
      from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
    ) a group by loc, bat having sum(q) < 0) s;

  for m in
    with moves as (
      select location_id as loc, batch_id as bat, movement as mv, -qty as q
      from public.stock_ledger where transaction_id = p_txn
      union all
      select (x ->> 'location_id')::bigint, (x ->> 'batch_id')::bigint, (x ->> 'movement')::public.movement, (x ->> 'qty')::int
      from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
    )
    select loc, bat, mv, sum(q)::int as q
    from moves
    group by 1, 2, 3
    having sum(q) <> 0
    order by loc, bat, (sum(q) < 0), mv
  loop
    insert into public.stock_balance (location_id, batch_id, qty) values (m.loc, m.bat, 0) on conflict do nothing;
    select qty into v_cur from public.stock_balance where location_id = m.loc and batch_id = m.bat for update;
    if v_cur + m.q < 0 then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', m.loc, 'batch_id', m.bat, 'available', v_cur, 'requested', -m.q)::text);
    end if;
    update public.stock_balance set qty = v_cur + m.q where location_id = m.loc and batch_id = m.bat;
    insert into public.stock_ledger (transaction_id, location_id, batch_id, qty, movement, tran_date)
    values (p_txn, m.loc, m.bat, m.q, m.mv, v_date);
  end loop;
  perform app.guard_past(v_down, v_date);
end $$;

-- ---------- 1. usage ----------

create or replace function app.post_usage(p_txn bigint, p_location bigint, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  l record;
  it public.items;
begin
  if p_lines is not null and jsonb_typeof(p_lines) <> 'array' then perform app.err('INVALID_LINE'); end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
    group by x ->> 'item_id' having count(*) > 1
  ) then
    perform app.err('INVALID_LINE', 'An item is listed twice');
  end if;

  for l in
    select (x ->> 'item_id')::bigint as item_id,
           coalesce((x ->> 'good')::int, 0) as good,
           coalesce((x ->> 'waste_open_vial')::int, 0) as open_vial,
           coalesce((x ->> 'waste_vvm')::int, 0) as vvm,
           coalesce((x ->> 'waste_expired')::int, 0) as expired,
           coalesce((x ->> 'waste_broken')::int, 0) as broken
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
  loop
    select * into it from public.items where id = l.item_id;
    if it.id is null then
      perform app.err('INVALID_ITEM', 'Unknown item');
    end if;
    if least(l.good, l.open_vial, l.vvm, l.expired, l.broken) < 0
       or l.good::bigint + l.open_vial + l.vvm + l.expired + l.broken > app.max_qty() then
      perform app.err('INVALID_QUANTITY', it.name);
    end if;
    -- only an antigen vial is opened and wasted after opening
    if it.type <> 'ANTIGEN' and l.open_vial > 0 then
      perform app.err('INVALID_QUANTITY', it.name);
    end if;
    continue when l.good + l.open_vial + l.vvm + l.expired + l.broken = 0;

    insert into public.usage_lines (transaction_id, item_id, good, waste_open_vial, waste_vvm, waste_expired, waste_broken)
    values (p_txn, l.item_id, l.good, l.open_vial, l.vvm, l.expired, l.broken);

    perform app.usage_take(p_txn, p_location, l.item_id, l.good, 'USED', false);
    perform app.usage_take(p_txn, p_location, l.item_id, l.open_vial, 'OPEN_VIAL_WASTE', false);
    perform app.usage_take(p_txn, p_location, l.item_id, l.vvm + l.broken, 'WASTAGE', false);
    perform app.usage_take(p_txn, p_location, l.item_id, l.expired, 'WASTAGE', true);
  end loop;
  -- an empty entry would use up the day
  if not exists (select 1 from public.usage_lines where transaction_id = p_txn) then perform app.err('NO_LINES'); end if;
end $$;

-- replaced by app.usage_take
drop function app.fefo_post(bigint, bigint, bigint, int, public.movement, boolean);

-- ---------- 3. sending ----------

create or replace function public.rpc_dispatch(p_to bigint, p_lines jsonb, p_request bigint default null, p_from bigint default null, p_batch_ref uuid default null, p_remark text default null)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles;
  v_from bigint;
  v_type public.txn_type;
  v_out public.movement;
  v_in public.movement;
  v_txn bigint;
  v_ref text;
  rq public.stock_requests;
  l record;
  it public.items;
  b public.batches;
  v_qty int;
  v_moves jsonb := '[]'::jsonb;
  v_over text;
begin
  if p_from is null then
    v_me := app.require('transfer.create');
    v_from := v_me.location_id;
    v_type := 'TRANSFER';
    v_out := 'TRANSFER_OUT';
    v_in := 'TRANSFER_IN';
    v_ref := app.new_ref('TR');
  else
    v_me := app.require('transfer.redistribute');
    v_from := p_from;
    v_type := 'REDISTRIBUTION';
    v_out := 'REDIST_OUT';
    v_in := 'REDIST_IN';
    -- a redistribution never answers a request
    if p_request is not null then perform app.err('INVALID_REQUEST'); end if;
    v_ref := app.new_ref('RD');
    if not app.is_child(p_from, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'from'); end if;
    if p_from = p_to then perform app.err('SAME_PLACE'); end if;
  end if;
  if p_to is null then perform app.err('DESTINATION_REQUIRED'); end if;
  if not app.is_child(p_to, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if length(coalesce(p_remark, '')) > 500 then perform app.err('TOO_LONG', 'remark'); end if;

  -- the same send again (the reply was lost and the user tried again): answer with the first one
  if p_batch_ref is not null then
    perform pg_advisory_xact_lock(hashtext(p_batch_ref::text || '/' || p_to));
    select s.id, s.ref into v_txn, v_over from public.stock_transactions s
    where s.batch_ref = p_batch_ref and s.from_location_id = v_from and s.to_location_id = p_to and s.type = v_type
      and s.created_by = v_me.id and s.tran_date = app.today() and s.status <> 'CANCELLED'
    order by s.id limit 1;
    if v_txn is not null then
      -- the lots may differ (the first send emptied one), the amounts may not
      if exists (
        select 1 from (
          select b1.item_id, sum(tl.vials) as n from public.stock_transaction_lines tl join public.batches b1 on b1.id = tl.batch_id
          where tl.transaction_id = v_txn group by 1) old
        full join (
          select b2.item_id, sum((x ->> 'vials')::int) as n
          from jsonb_array_elements(case when jsonb_typeof(p_lines) = 'array' then p_lines else '[]'::jsonb end) x
          join public.batches b2 on b2.id = (x ->> 'batch_id')::bigint
          where (x ->> 'vials')::int > 0 group by 1) new using (item_id)
        where old.n is distinct from new.n
      ) then
        perform app.err('ALREADY_SENT', v_over);
      end if;
      return v_over;
    end if;
    v_over := null;
  end if;

  if v_type = 'TRANSFER' then
    if p_request is not null then
      select * into rq from public.stock_requests where id = p_request for update;
      if rq.id is null or rq.to_location_id <> v_from or rq.from_location_id <> p_to or rq.status not in ('APPROVED', 'PARTIAL') then
        perform app.err('INVALID_REQUEST');
      end if;
    elsif v_me.role = 'DCC' then
      perform app.err('REQUEST_REQUIRED', 'A DCC sends to a facility only against an approved request');
    end if;
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, batch_ref, remark,
                                         dispatched_at, received_at, received_by, created_by)
  values (v_ref, v_type, 'RECEIVED', app.today(), v_from, p_to, p_request, p_batch_ref, nullif(trim(p_remark), ''),
          now(), now(), v_me.id, v_me.id)
  returning id into v_txn;

  for l in
    select (x ->> 'batch_id')::bigint as batch_id, (x ->> 'vials')::int as vials
    from jsonb_array_elements(p_lines) x
  loop
    if l.vials < 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
    continue when coalesce(l.vials, 0) = 0;
    select * into b from public.batches where id = l.batch_id;
    if b.id is null then perform app.err('INVALID_BATCH'); end if;
    select * into it from public.items where id = b.item_id;
    -- an expired lot is wasted, never sent on
    if b.expiry <= app.today() then
      perform app.err('LOT_EXPIRED_SEND', format('%s lot %s expired on %s', it.name, b.lot, b.expiry));
    end if;
    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
    values (v_txn, l.batch_id, l.vials, v_qty, v_qty);
    v_moves := v_moves || jsonb_build_array(
      jsonb_build_object('location_id', v_from, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out),
      jsonb_build_object('location_id', p_to, 'batch_id', l.batch_id, 'qty', v_qty, 'movement', v_in));
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  -- against a request: up to the approved vials, and no vaccine that was not asked for
  -- (diluents and accessories that go with the vaccines may come on top)
  if p_request is not null then
    select i.name into v_over
    from (select bb.item_id, sum(tl.vials) as n from public.stock_transaction_lines tl
          join public.batches bb on bb.id = tl.batch_id where tl.transaction_id = v_txn group by 1) s
    join public.items i on i.id = s.item_id
    left join public.stock_request_lines rl on rl.request_id = p_request and rl.item_id = s.item_id
    where (rl.item_id is not null and s.n > coalesce(rl.approved_vials, 0)) or (rl.item_id is null and i.type = 'ANTIGEN')
    order by i.id limit 1;
    if v_over is not null then perform app.err('OVER_APPROVED', v_over); end if;
  end if;

  -- stock_post locks balances and refuses to go below zero
  perform app.stock_post(v_txn, v_moves);
  if p_request is not null then
    update public.stock_requests set status = 'DISPATCHED' where id = p_request;
  end if;
  return v_ref;
end $$;

create or replace function public.rpc_request_approve_send(p_request bigint, p_lines jsonb, p_note text default null, p_extra jsonb default '[]'::jsonb)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('request.approve');
  rq public.stock_requests;
  v_ref text := app.new_ref('TR');
  v_txn bigint;
  ln record;
  it public.items;
  r record;
  v_need int;
  v_take int;
  v_moves jsonb := '[]'::jsonb;
  v_want jsonb := '[]'::jsonb;
  w record;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or rq.to_location_id <> v_me.location_id then perform app.err('NOT_FOUND', 'request'); end if;
  if rq.status <> 'PENDING' then perform app.err('ALREADY_DECIDED'); end if;
  if not app.is_child(rq.from_location_id, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if length(coalesce(p_note, '')) > 500 then perform app.err('TOO_LONG', 'note'); end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb) || coalesce(p_extra, '[]'::jsonb)) x
    where (x ->> 'vials')::int < 0 or (x ->> 'vials')::int > app.max_qty()
  ) then
    perform app.err('INVALID_QUANTITY');
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) x
    where not exists (select 1 from public.items i where i.id = (x ->> 'item_id')::bigint and i.is_active)
  ) then
    perform app.err('INVALID_ITEM');
  end if;

  -- approved amounts: anything 0 or more; lines left out keep the asked amount
  update public.stock_request_lines rl
  set approved_vials = coalesce((
    select (x ->> 'vials')::int from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'item_id')::bigint = rl.item_id
  ), rl.requested_vials)
  where rl.request_id = p_request;

  -- what to send: the approved lines, then the extra lines (summed per item)
  for ln in
    select item_id, sum(vials)::int as vials from (
      select item_id, approved_vials as vials from public.stock_request_lines where request_id = p_request
      union all
      select (x ->> 'item_id')::bigint, coalesce((x ->> 'vials')::int, 0)
      from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) x
    ) s
    group by item_id
    having sum(vials) > 0
    order by item_id
  loop
    v_want := v_want || jsonb_build_array(jsonb_build_object('item_id', ln.item_id, 'vials', ln.vials));
  end loop;
  if jsonb_array_length(v_want) = 0 then perform app.err('NO_LINES', 'Approve at least one vial, or reject the request'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, remark,
                                         dispatched_at, received_at, received_by, created_by)
  values (v_ref, 'TRANSFER', 'RECEIVED', app.today(), rq.to_location_id, rq.from_location_id, p_request,
          nullif(trim(p_note), ''), now(), now(), v_me.id, v_me.id)
  returning id into v_txn;

  for w in select (x ->> 'item_id')::bigint as item_id, (x ->> 'vials')::int as vials from jsonb_array_elements(v_want) x loop
    select * into it from public.items where id = w.item_id;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    v_need := w.vials * it.pack_size;
    for r in
      select sb.batch_id, sb.qty
      from public.stock_balance sb join public.batches b on b.id = sb.batch_id
      where sb.location_id = rq.to_location_id and b.item_id = w.item_id and sb.qty > 0 and b.expiry > app.today()
      order by b.expiry, b.id
    loop
      exit when v_need <= 0;
      -- whole vials only
      v_take := least(v_need, (r.qty / it.pack_size) * it.pack_size);
      continue when v_take <= 0;
      insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
      values (v_txn, r.batch_id, v_take / it.pack_size, v_take, v_take);
      v_moves := v_moves || jsonb_build_array(
        jsonb_build_object('location_id', rq.to_location_id, 'batch_id', r.batch_id, 'qty', -v_take, 'movement', 'TRANSFER_OUT'),
        jsonb_build_object('location_id', rq.from_location_id, 'batch_id', r.batch_id, 'qty', v_take, 'movement', 'TRANSFER_IN'));
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', rq.to_location_id, 'item_id', w.item_id, 'short', v_need)::text);
    end if;
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  -- stock_post locks balances and refuses to go below zero
  perform app.stock_post(v_txn, v_moves);
  update public.stock_requests
  set status = 'DISPATCHED', decided_by = v_me.id, decided_at = now(), note = coalesce(nullif(trim(p_note), ''), note)
  where id = p_request;
  perform app.audit('request.approve_send', 'stock_requests', rq.ref, null, jsonb_build_object('transfer', v_ref, 'extra', p_extra));
  return v_ref;
end $$;

-- ---------- 4. edits ----------

create or replace function public.rpc_transfer_edit(p_txn bigint, p_lines jsonb, p_to bigint default null, p_received boolean default null, p_remark text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.edit');
  t public.stock_transactions;
  v_to bigint;
  v_out public.movement;
  v_in public.movement;
  l record;
  b public.batches;
  it public.items;
  v_qty int;
  v_moves jsonb := '[]'::jsonb;
  v_had bigint[];
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type not in ('TRANSFER', 'REDISTRIBUTION') then perform app.err('NOT_FOUND', 'transfer'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;

  v_to := coalesce(p_to, t.to_location_id);
  if v_to = t.from_location_id then perform app.err('SAME_PLACE'); end if;
  if not exists (select 1 from public.locations where id = v_to and is_active) then perform app.err('DESTINATION_REQUIRED'); end if;
  if v_me.role <> 'ADMIN' and not app.in_scope(v_to) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if v_to <> t.to_location_id then
    -- a new place follows the rule for sending: directly under the sender, or for a redistribution under the same place
    if not exists (
      select 1 from public.locations d join public.locations s on s.id = t.from_location_id
      where d.id = v_to and d.parent_id = case when t.type = 'TRANSFER' then s.id else s.parent_id end
    ) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
    if t.request_id is not null then perform app.err('REQUEST_PLACE_FIXED'); end if;
  end if;
  select coalesce(array_agg(batch_id), '{}') into v_had from public.stock_transaction_lines where transaction_id = p_txn;
  if length(coalesce(p_remark, '')) > 500 then perform app.err('TOO_LONG', 'remark'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;
  if exists (select 1 from jsonb_array_elements(p_lines) x where coalesce((x ->> 'vials')::int, 0) > 0 group by x ->> 'batch_id' having count(*) > 1) then
    perform app.err('INVALID_LINE', 'A lot is listed twice');
  end if;

  perform app.audit('transfer.edit', 'stock_transactions', t.ref,
    jsonb_build_object('to', t.to_location_id, 'status', t.status,
      'lines', (select jsonb_agg(jsonb_build_object('batch_id', batch_id, 'vials', vials)) from public.stock_transaction_lines where transaction_id = p_txn)),
    jsonb_build_object('to', v_to, 'lines', p_lines));

  delete from public.stock_transaction_lines where transaction_id = p_txn;

  v_out := case when t.type = 'TRANSFER' then 'TRANSFER_OUT' else 'REDIST_OUT' end;
  v_in := case when t.type = 'TRANSFER' then 'TRANSFER_IN' else 'REDIST_IN' end;

  for l in
    select (x ->> 'batch_id')::bigint as batch_id, (x ->> 'vials')::int as vials
    from jsonb_array_elements(p_lines) x
  loop
    if l.vials is null or l.vials < 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
    continue when l.vials = 0;
    select * into b from public.batches where id = l.batch_id;
    if b.id is null then perform app.err('INVALID_BATCH'); end if;
    select * into it from public.items where id = b.item_id;
    if b.expiry <= t.tran_date and not (b.id = any (v_had)) then
      perform app.err('LOT_EXPIRED_SEND', format('%s lot %s expired on %s', it.name, b.lot, b.expiry));
    end if;
    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
    values (p_txn, l.batch_id, l.vials, v_qty, v_qty);
    v_moves := v_moves || jsonb_build_array(
      jsonb_build_object('location_id', t.from_location_id, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out),
      jsonb_build_object('location_id', v_to, 'batch_id', l.batch_id, 'qty', v_qty, 'movement', v_in));
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  perform app.stock_repost(p_txn, v_moves);
  perform app.undo_differences(p_txn);
  update public.stock_transactions
  set to_location_id = v_to,
      remark = coalesce(nullif(trim(p_remark), ''), remark),
      status = 'RECEIVED'::public.txn_status,
      received_by = coalesce(received_by, v_me.id),
      received_at = coalesce(received_at, now())
  where id = p_txn;
  -- the request shows what was really sent
  if t.request_id is not null then
    update public.stock_request_lines rl
    set approved_vials = coalesce((
      select sum(tl.vials) from public.stock_transaction_lines tl join public.batches bb on bb.id = tl.batch_id
      where tl.transaction_id = p_txn and bb.item_id = rl.item_id), 0)
    where rl.request_id = t.request_id;
  end if;
end $$;

create or replace function public.rpc_receive_edit(p_txn bigint, p_lines jsonb, p_source text default null, p_reference text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.edit');
  t public.stock_transactions;
  l record;
  it public.items;
  v_batch bigint;
  v_expiry date;
  v_qty int;
  v_source text;
  v_moves jsonb := '[]'::jsonb;
  v_had bigint[];
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type <> 'RECEIVE' then perform app.err('NOT_FOUND', 'receipt'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;
  v_source := coalesce(nullif(trim(p_source), ''), t.source);
  if coalesce(v_source, '') = '' then perform app.err('SOURCE_REQUIRED'); end if;
  if length(v_source) > 100 or length(coalesce(p_reference, '')) > 100 then perform app.err('TOO_LONG'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;

  perform app.audit('receive.edit', 'stock_transactions', t.ref,
    jsonb_build_object('source', t.source,
      'lines', (select jsonb_agg(jsonb_build_object('batch_id', batch_id, 'vials', vials)) from public.stock_transaction_lines where transaction_id = p_txn)),
    jsonb_build_object('source', v_source, 'lines', p_lines));

  select coalesce(array_agg(batch_id), '{}') into v_had from public.stock_transaction_lines where transaction_id = p_txn;
  delete from public.stock_transaction_lines where transaction_id = p_txn;

  for l in
    select (x ->> 'item_id')::bigint as item_id, upper(trim(x ->> 'lot')) as lot, (x ->> 'expiry')::date as expiry,
           (x ->> 'vials')::int as vials, coalesce((x ->> 'damaged')::boolean, false) as damaged
    from jsonb_array_elements(p_lines) x
  loop
    select * into it from public.items where id = l.item_id;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY', it.name); end if;
    if coalesce(l.lot, '') = '' then perform app.err('LOT_REQUIRED', it.name); end if;
    if length(l.lot) > 40 then perform app.err('TOO_LONG', 'lot'); end if;
    if l.expiry is null then perform app.err('EXPIRY_REQUIRED', it.name); end if;

    -- stock that had already expired is not taken in; a lot already on this receipt may stay
    if l.expiry <= t.tran_date and not exists (
      select 1 from public.batches where id = any (v_had) and item_id = it.id and lot = l.lot
    ) then
      perform app.err('EXPIRY_PAST', format('%s lot %s', it.name, l.lot));
    end if;

    select id, expiry into v_batch, v_expiry from public.batches where item_id = it.id and lot = l.lot;
    if v_batch is null then
      insert into public.batches (item_id, lot, expiry) values (it.id, l.lot, l.expiry) returning id into v_batch;
    elsif v_expiry <> l.expiry then
      perform app.err('LOT_EXPIRY_MISMATCH', format('%s lot %s is recorded with expiry %s', it.name, l.lot, v_expiry));
    end if;

    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, condition, wastage_reason)
    values (p_txn, v_batch, l.vials, v_qty, case when l.damaged then 'DAMAGED' else 'GOOD' end::public.line_condition,
            case when l.damaged then 'BROKEN' end::public.wastage_reason);
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', v_batch, 'qty', v_qty, 'movement', 'RECEIVED'));
    if l.damaged then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', v_batch, 'qty', -v_qty, 'movement', 'WASTAGE'));
    end if;
  end loop;

  perform app.stock_repost(p_txn, v_moves);
  update public.stock_transactions
  set source = v_source, reference_no = coalesce(nullif(trim(p_reference), ''), reference_no)
  where id = p_txn;
end $$;

-- ---------- 5. cancel ----------

create or replace function public.rpc_cancel(p_txn bigint, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.cancel');
  t public.stock_transactions;
begin
  if coalesce(trim(p_reason), '') = '' then perform app.err('REASON_REQUIRED'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;
  perform app.stock_reverse(p_txn);
  perform app.undo_differences(p_txn);
  update public.stock_transactions set status = 'CANCELLED', remark = coalesce(remark || ' | ', '') || 'Cancelled: ' || trim(p_reason) where id = p_txn;
  if t.request_id is not null
     and (select status from public.stock_requests where id = t.request_id) = 'DISPATCHED' then
    update public.stock_request_lines set approved_vials = null where request_id = t.request_id;
    update public.stock_requests set status = 'PENDING', decided_by = null, decided_at = null where id = t.request_id;
  end if;
  perform app.audit('transaction.cancel', 'stock_transactions', t.ref, to_jsonb(t), jsonb_build_object('reason', p_reason, 'by', v_me.id));
end $$;

-- ---------- 6. items ----------

create or replace function public.rpc_item_save(p_id bigint, p_name text, p_type item_type, p_parent_id bigint, p_base_unit base_unit, p_pack_unit pack_unit, p_pack_size integer, p_sort_order integer default 0, p_is_active boolean default true, p_rules jsonb default null)
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.items;
  v_id bigint;
  r record;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if length(trim(p_name)) > 100 then perform app.err('TOO_LONG', 'name'); end if;
  if p_type is null then perform app.err('TYPE_REQUIRED'); end if;
  if p_base_unit is null or p_pack_unit is null then perform app.err('UNIT_REQUIRED'); end if;
  if coalesce(p_pack_size, 0) < 1 or p_pack_size > 10000 then perform app.err('INVALID_PACK_SIZE'); end if;
  if p_type = 'DILUENT' and (p_parent_id is null or (select type from public.items where id = p_parent_id) is distinct from 'ANTIGEN') then
    perform app.err('DILUENT_NEEDS_ANTIGEN', 'A diluent belongs to an antigen');
  end if;
  if p_rules is not null and jsonb_typeof(p_rules) <> 'array' then perform app.err('INVALID_LINE'); end if;
  if p_type <> 'ANTIGEN' and jsonb_array_length(coalesce(p_rules, '[]'::jsonb)) > 0 then
    perform app.err('INVALID_ITEM', 'Only an antigen has supplies that go with it');
  end if;

  if p_id is not null then
    select * into v_old from public.items where id = p_id for update;
    if v_old.id is null then perform app.err('NOT_FOUND', 'item'); end if;
    -- changing the pack size would change what every recorded vial meant
    if v_old.pack_size <> p_pack_size and exists (
      select 1 from public.stock_ledger l join public.batches b on b.id = l.batch_id where b.item_id = p_id) then
      perform app.err('PACK_SIZE_LOCKED', 'This item has stock history; its pack size cannot change');
    end if;
    if v_old.type <> p_type and exists (select 1 from public.batches where item_id = p_id) then
      perform app.err('TYPE_LOCKED', 'This item has lots; its type cannot change');
    end if;
    -- a used item has stock or history that every screen still has to show
    if v_old.is_active and not coalesce(p_is_active, true) and (
      exists (select 1 from public.batches where item_id = p_id)
      or exists (select 1 from public.usage_lines where item_id = p_id)
      or exists (select 1 from public.stock_request_lines where item_id = p_id)
    ) then
      perform app.err('ITEM_USED', v_old.name);
    end if;
    if p_parent_id = p_id then perform app.err('DILUENT_NEEDS_ANTIGEN'); end if;
  end if;

  begin
    if p_id is null then
      insert into public.items (name, type, parent_id, base_unit, pack_unit, pack_size, sort_order, is_active)
      values (trim(p_name), p_type, case when p_type = 'DILUENT' then p_parent_id end,
              p_base_unit, p_pack_unit, p_pack_size, coalesce(p_sort_order, 0), coalesce(p_is_active, true))
      returning id into v_id;
      perform app.audit('item.create', 'items', v_id::text, null, jsonb_build_object('name', p_name, 'pack_size', p_pack_size));
    else
      update public.items
      set name = trim(p_name), type = p_type, parent_id = case when p_type = 'DILUENT' then p_parent_id end,
          base_unit = p_base_unit, pack_unit = p_pack_unit, pack_size = p_pack_size,
          sort_order = coalesce(p_sort_order, sort_order), is_active = coalesce(p_is_active, true)
      where id = p_id;
      v_id := p_id;
      perform app.audit('item.update', 'items', p_id::text, to_jsonb(v_old),
        jsonb_build_object('name', p_name, 'pack_size', p_pack_size, 'is_active', p_is_active));
    end if;
  exception
    when unique_violation then perform app.err('NAME_TAKEN', 'Another item has this name');
  end;

  -- an item that is no longer an antigen keeps no supplies
  if p_type <> 'ANTIGEN' then
    delete from public.item_accessory_rules where antigen_id = v_id;
  elsif p_rules is not null then
    delete from public.item_accessory_rules where antigen_id = v_id;
    for r in
      select (x ->> 'accessory_id')::bigint as accessory_id, (x ->> 'qty')::numeric as qty, x ->> 'per' as per
      from jsonb_array_elements(p_rules) x
    loop
      if (select type from public.items where id = r.accessory_id) is distinct from 'ACCESSORY' then
        perform app.err('INVALID_ITEM', 'A supply that goes with an antigen is a supply item');
      end if;
      if coalesce(r.qty, 0) <= 0 or r.qty > 999999 or r.per is null or r.per not in ('DOSE', 'VIAL') then perform app.err('INVALID_QUANTITY'); end if;
      begin
        insert into public.item_accessory_rules (antigen_id, accessory_id, qty, per)
        values (v_id, r.accessory_id, r.qty, r.per::public.rule_per);
      exception when unique_violation then perform app.err('INVALID_LINE', 'A supply is listed twice');
      end;
    end loop;
    perform app.audit('item.rules', 'item_accessory_rules', v_id::text, null, p_rules);
  end if;
  return v_id;
end $$;

revoke all on function app.free_on(bigint, bigint, date) from public;
revoke all on function app.guard_past(jsonb, date) from public;
revoke all on function app.usage_take(bigint, bigint, bigint, int, public.movement, boolean) from public;
