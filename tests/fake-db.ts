import type { SupabaseClient } from "@supabase/supabase-js";
import type { Row } from "@/lib/paging";

/** Answers like the real server: filters, and never more than 1000 rows a call. Keeps a log of what was asked. */
export function fakeDb(tables: Record<string, Row[]>) {
  const calls: { table: string; select: string; gtId?: number }[] = [];
  const from = (table: string) => {
    let list = tables[table] ?? [];
    let span: [number, number] = [0, 999];
    const call: (typeof calls)[number] = { table, select: "" };
    const val = (r: Row, k: string) => r[k] as string | number;
    const q = {
      select: (s: string) => { call.select = s; return q; },
      eq: (k: string, v: unknown) => { if (!k.includes(".")) list = list.filter((r) => r[k] === v); return q; },
      neq: (k: string, v: unknown) => { list = list.filter((r) => r[k] !== v); return q; },
      gt: (k: string, v: string | number) => { if (k === "id") call.gtId = v as number; list = list.filter((r) => val(r, k) > v); return q; },
      gte: (k: string, v: string | number) => { list = list.filter((r) => val(r, k) >= v); return q; },
      lt: (k: string, v: string | number) => { list = list.filter((r) => val(r, k) < v); return q; },
      in: (k: string, v: unknown[]) => { list = list.filter((r) => v.includes(r[k])); return q; },
      or: () => q,
      order: () => q,
      limit: (n: number) => { span = [0, n - 1]; return q; },
      range: (a: number, b: number) => { span = [a, b]; return q; },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
        calls.push(call);
        return Promise.resolve({ data: list.slice(span[0], Math.min(span[1] + 1, span[0] + 1000)), error: null }).then(ok, bad);
      },
    };
    return q;
  };
  return { sb: { from } as unknown as SupabaseClient, calls, tables };
}

/** one region with one health facility, one vaccine, one lot */
export function seed(today: string) {
  const period = today.slice(0, 7);
  return {
    locations: [
      { id: 1, name: "Region", parent_id: null, level: "REGION", facility_type: null, ownership: null, is_active: true },
      { id: 2, name: "Hodan", parent_id: 1, level: "FACILITY", facility_type: null, ownership: null, is_active: true },
    ],
    profiles: [{ id: "u1", email: "a@example.test", full_name: "Test Person", phone: null, role: "REGION", location_id: 1, is_active: true }],
    items: [{ id: 1, name: "BCG", type: "ANTIGEN", parent_id: null, base_unit: "dose", pack_unit: "vial", pack_size: 20, is_active: true }],
    batches: [{ id: 1, item_id: 1, lot: "L1", expiry: "2099-01-01" }],
    stock_balance: [{ location_id: 1, batch_id: 1, qty: 400 }, { location_id: 2, batch_id: 1, qty: 40 }],
    stock_ledger: [{ id: 1, location_id: 1, batch_id: 1, period, tran_date: today, movement: "RECEIVED", qty: 440 }],
    periods: [{ period, status: "OPEN", closed_by: null, closed_at: null }],
  } as Record<string, Row[]>;
}
