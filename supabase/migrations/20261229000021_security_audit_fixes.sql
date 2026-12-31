-- Fixes from the security audit of 2026-12-28.
--   1. closing a month also locks every month before it (its opening and closing are computed from them),
--      and a stock posting can no longer slip into a month while it is being closed
--   2. a deactivated account reads nothing except its own profile
--   3. deleting, cancelling or editing a transfer also undoes the stock its resolved differences added
--   4. a sign-in email changes only through /api/admin/users
-- Deploy together with the app: the route now saves the profile email first, which (4) relies on.

-- ---------- 1. months ----------
-- Every stock change calls this before it posts. The shared lock is held to the end of the transaction;
-- rpc_period_close takes the exclusive one, so it waits for postings under way and later postings see
-- the closed month. The lock is its own statement so that the read after it gets a fresh snapshot.
create or replace function app.ensure_period_open(p_date date) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_closed text;
begin
  perform pg_advisory_xact_lock_shared(hashtext('app.periods'));
  insert into public.periods (period) values (app.period_of(p_date)) on conflict do nothing;
  select min(period) into v_closed from public.periods
  where status = 'CLOSED' and period >= app.period_of(p_date);
  if v_closed is not null then
    perform app.err('PERIOD_CLOSED', format('%s is closed', v_closed));
  end if;
end $$;

create or replace function public.rpc_period_close(p_period text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('period.close');
begin
  if p_period is null or p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform app.err('INVALID_PERIOD'); end if;
  -- a month that has not started cannot be closed
  if p_period > app.period_of(app.today()) then perform app.err('INVALID_PERIOD', 'This month has not started'); end if;
  -- wait for stock postings under way (see app.ensure_period_open)
  perform pg_advisory_xact_lock(hashtext('app.periods'));
  insert into public.periods (period) values (p_period) on conflict do nothing;
  if exists (select 1 from public.periods where period = p_period and status = 'CLOSED') then
    perform app.err('ALREADY_CLOSED');
  end if;
  update public.periods set status = 'CLOSED', closed_by = v_me.id, closed_at = now() where period = p_period and status = 'OPEN';
  perform app.audit('period.close', 'periods', p_period, null, null);
end $$;

-- ---------- 2. deactivated accounts ----------
create function app.is_active_user() returns boolean
language sql stable security definer
set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active) $$;
revoke all on function app.is_active_user() from public;
grant execute on function app.is_active_user() to authenticated;

alter policy read_locations on public.locations using ((select app.is_active_user()));
alter policy read_items on public.items using ((select app.is_active_user()));
alter policy read_rules on public.item_accessory_rules using ((select app.is_active_user()));
alter policy read_batches on public.batches using ((select app.is_active_user()));
alter policy read_periods on public.periods using ((select app.is_active_user()));

-- ---------- 3. differences of a deleted or edited transfer ----------
-- Resolving a difference as RETURNED or FOUND added stock with a separate ADJUSTMENT document, linked
-- to the transfer by its remark ("<transfer ref> RETURNED"). When the transfer itself is undone or
-- replaced, that stock has to go too. Differences still open are settled: the whole quantity is back.
create function app.undo_differences(p_txn bigint) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_ref text;
  a record;
begin
  select ref into v_ref from public.stock_transactions where id = p_txn;
  for a in
    select id from public.stock_transactions
    where type = 'ADJUSTMENT' and status <> 'CANCELLED' and remark in (v_ref || ' RETURNED', v_ref || ' FOUND')
    order by id
    for update
  loop
    perform app.stock_reverse(a.id);
    update public.stock_transactions set status = 'CANCELLED', remark = remark || ' | Transfer deleted or edited' where id = a.id;
  end loop;

  update public.transfer_discrepancies d
  set resolution = 'RETURNED', resolved_by = auth.uid(), resolved_at = now(), note = 'Transfer deleted'
  from public.stock_transaction_lines l
  where l.id = d.line_id and l.transaction_id = p_txn and d.resolution = 'PENDING';
end $$;
revoke all on function app.undo_differences(bigint) from public;

create or replace function public.rpc_resolve_discrepancy(p_line bigint, p_resolution public.disc_resolution, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('discrepancy.resolve');
  d public.transfer_discrepancies;
  ln public.stock_transaction_lines;
  t public.stock_transactions;
  v_txn bigint;
  v_diff int;
begin
  -- the transfer is locked first, as delete and edit do
  select s.* into t from public.stock_transactions s
  where s.id = (select l.transaction_id from public.stock_transaction_lines l where l.id = p_line) for update;
  select * into d from public.transfer_discrepancies where line_id = p_line for update;
  if d.line_id is null then perform app.err('NOT_FOUND', 'difference'); end if;
  if not (t.from_location_id = v_me.location_id or v_me.role = 'ADMIN'
          or exists (select 1 from public.locations where id = t.from_location_id and parent_id = v_me.location_id)) then
    perform app.err('FORBIDDEN', 'The sender or the administrator decides');
  end if;
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;
  if d.resolution <> 'PENDING' then perform app.err('ALREADY_RESOLVED'); end if;
  if p_resolution is null or p_resolution = 'PENDING' then perform app.err('INVALID_RESOLUTION'); end if;
  select * into ln from public.stock_transaction_lines where id = p_line;
  v_diff := ln.quantity - ln.received_quantity;

  if p_resolution in ('RETURNED', 'FOUND') then
    -- app.undo_differences finds this document by its remark
    insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, remark, created_by)
    values (app.new_ref('AD'), 'ADJUSTMENT', 'POSTED', app.today(), t.from_location_id, t.to_location_id,
            format('%s %s', t.ref, p_resolution), v_me.id)
    returning id into v_txn;
    perform app.stock_post(v_txn, jsonb_build_array(jsonb_build_object(
      'location_id', case when p_resolution = 'RETURNED' then t.from_location_id else t.to_location_id end,
      'batch_id', ln.batch_id, 'qty', v_diff,
      'movement', case when p_resolution = 'RETURNED' then 'ADJUSTMENT' else 'TRANSFER_IN' end)));
  end if;

  update public.transfer_discrepancies
  set resolution = p_resolution, resolved_by = v_me.id, resolved_at = now(), note = nullif(trim(p_note), '')
  where line_id = p_line;
  perform app.audit('discrepancy.resolve', 'transfer_discrepancies', t.ref, null, jsonb_build_object('resolution', p_resolution));
end $$;

-- the next three are unchanged except for the call to app.undo_differences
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
  perform app.audit('transaction.cancel', 'stock_transactions', t.ref, to_jsonb(t), jsonb_build_object('reason', p_reason, 'by', v_me.id));
end $$;

create or replace function public.rpc_txn_delete(p_txn bigint, p_reason text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.delete');
  t public.stock_transactions;
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'Deleted');
begin
  if length(v_reason) > 500 then perform app.err('TOO_LONG', 'reason'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;

  perform app.stock_reverse(p_txn);
  perform app.undo_differences(p_txn);
  update public.stock_transactions
  set status = 'CANCELLED', remark = left(coalesce(remark || ' | ', '') || 'Deleted: ' || v_reason, 1000)
  where id = p_txn;

  if t.request_id is not null
     and (select status from public.stock_requests where id = t.request_id) = 'DISPATCHED' then
    update public.stock_request_lines set approved_vials = null where request_id = t.request_id;
    update public.stock_requests set status = 'PENDING', decided_by = null, decided_at = null where id = t.request_id;
  end if;

  perform app.audit('transaction.delete', 'stock_transactions', t.ref,
    jsonb_build_object('txn', to_jsonb(t), 'lines', (select jsonb_agg(to_jsonb(l)) from public.stock_transaction_lines l where l.transaction_id = p_txn)),
    jsonb_build_object('reason', v_reason, 'by', v_me.id));
end $$;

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
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type not in ('TRANSFER', 'REDISTRIBUTION') then perform app.err('NOT_FOUND', 'transfer'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;

  v_to := coalesce(p_to, t.to_location_id);
  if v_to = t.from_location_id then perform app.err('SAME_PLACE'); end if;
  if not exists (select 1 from public.locations where id = v_to and is_active) then perform app.err('DESTINATION_REQUIRED'); end if;
  if v_me.role <> 'ADMIN' and not app.in_scope(v_to) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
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
end $$;

-- ---------- 4. sign-in email ----------
-- /api/admin/users saves the new address in profiles first, then in Auth. Any other change (a signed-in
-- user calling the Auth API directly) does not match the profile and is refused. This also applies to a
-- change made by hand in the Supabase dashboard: use Admin > Users.
create function app.guard_auth_email() returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email
     and exists (select 1 from public.profiles p where p.id = new.id and p.email is distinct from lower(new.email)) then
    perform app.err('FORBIDDEN', 'The sign-in email is changed by a manager');
  end if;
  return new;
end $$;
revoke all on function app.guard_auth_email() from public;
create trigger guard_auth_email before update of email on auth.users
  for each row execute function app.guard_auth_email();
