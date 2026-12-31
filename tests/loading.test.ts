import { beforeEach, describe, expect, it } from "vitest";
import { forgetLive, loadLive } from "@/lib/live";
import { loadQueue } from "@/lib/load-queue";
import { TODAY, balances, flows, locations, transfers } from "@/lib/model";
import { allRows } from "@/lib/paging";
import { fakeDb, seed } from "./fake-db";

const me = { who: "u1|REGION|1", locationId: 1 };
beforeEach(() => forgetLive());

describe("allRows", () => {
  it.each([0, 1, 999, 1000, 1001, 5000, 7321])("reads all %i rows, in order", async (n) => {
    const all = Array.from({ length: n }, (_, id) => ({ id }));
    const got = await allRows((a, b) => Promise.resolve({ data: all.slice(a, b + 1), error: null }));
    expect(got).toEqual(all);
  });
  it("fails loudly instead of returning part of the rows", async () => {
    const page = (a: number) => Promise.resolve(a ? { data: null, error: { message: "boom" } } : { data: Array(1000).fill({}), error: null });
    await expect(allRows(page)).rejects.toThrow("boom");
  });
});

describe("loadLive", () => {
  it("loads stock past the server's 1000 rows", async () => {
    const t = seed(TODAY);
    t.batches = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, item_id: 1, lot: `L${i}`, expiry: "2099-01-01" }));
    t.stock_balance = t.batches.map((b) => ({ location_id: 1, batch_id: b.id, qty: 10 }));
    await loadLive(fakeDb(t).sb, me);
    expect(balances.reduce((s, b) => s + b.doses, 0)).toBe(25_000);
  });

  it("loads every transfer of the last 12 months, not the latest 300", async () => {
    const t = seed(TODAY);
    t.stock_transactions = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1, ref: `T${i}`, type: "TRANSFER", status: "RECEIVED", from_location_id: 1, to_location_id: 2,
      dispatched_at: `${TODAY}T08:00:00.000Z`, received_at: null, created_by: "u1", lines: [],
    }));
    await loadLive(fakeDb(t).sb, me);
    expect(transfers).toHaveLength(1200);
  });

  it("reloads only the asked part and keeps the rest", async () => {
    const db = fakeDb(seed(TODAY));
    await loadLive(db.sb, me);
    db.calls.length = 0;
    db.tables.stock_balance[0].qty = 100;
    await loadLive(db.sb, me, ["stock"]);
    expect([...new Set(db.calls.map((c) => c.table))].sort()).toEqual(["stock_balance", "stock_ledger"]);
    expect(balances.find((b) => b.storeId === "1")?.doses).toBe(100);
    expect(locations).toHaveLength(2);
  });

  it("reads only new ledger rows and never counts one twice", async () => {
    const t = seed(TODAY);
    const row = (id: number) => ({ id, location_id: 1, batch_id: 1, period: TODAY.slice(0, 7), tran_date: TODAY, movement: "RECEIVED", qty: 1 });
    t.stock_ledger = Array.from({ length: 3000 }, (_, i) => row(i + 1)).filter((r) => r.id !== 2990);
    const db = fakeDb(t);
    await loadLive(db.sb, me);
    db.calls.length = 0;
    // 2990 was handed out earlier but saved later than 3000
    db.tables.stock_ledger.push(row(2990), row(3001));
    await loadLive(db.sb, me, ["stock"]);
    const asked = db.calls.filter((c) => c.table === "stock_ledger");
    expect(asked).toHaveLength(1);
    expect(asked[0].gtId).toBeGreaterThan(0);
    expect(flows.reduce((s, f) => s + f.net, 0)).toBe(3001);
  });

  it("reads everything again when places change", async () => {
    const db = fakeDb(seed(TODAY));
    await loadLive(db.sb, me);
    db.calls.length = 0;
    db.tables.locations = db.tables.locations.map((l) => ({ ...l, name: `${l.name} x` }));
    await loadLive(db.sb, me, ["setup"]);
    expect(db.calls.find((c) => c.table === "stock_ledger")?.gtId).toBe(0);
  });

  it("never reuses rows loaded for someone else", async () => {
    await loadLive(fakeDb(seed(TODAY)).sb, me);
    const other = seed(TODAY);
    other.stock_balance = [{ location_id: 2, batch_id: 1, qty: 40 }];
    other.stock_ledger = [];
    await loadLive(fakeDb(other).sb, { who: "u2|FACILITY|2", locationId: 2 }, ["periods"]);
    expect(balances.map((b) => b.storeId)).toEqual(["2"]);
    expect(flows).toHaveLength(0);
  });

  it("handles a big year of movements", async () => {
    const t = seed(TODAY);
    t.locations = Array.from({ length: 150_000 }, (_, i) => ({ ...t.locations[0], id: i + 1, name: `P${i}` }));
    await loadLive(fakeDb(t).sb, me);
    expect(locations).toHaveLength(150_000);
  });
});

describe("loadQueue", () => {
  it("never overlaps, merges waiting requests, and starts after the request", async () => {
    const seen: string[][] = [];
    let open = 0;
    const load = loadQueue<string>(async (p) => {
      expect(++open).toBe(1);
      seen.push([...p]);
      await new Promise((r) => setTimeout(r, 5));
      open--;
    });
    const first = load(["a"]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.all([first, load(["b"]), load(["c", "b"])]);
    expect(seen).toEqual([["a"], ["b", "c"]]);
  });
  it("asks again for parts that failed", async () => {
    const seen: string[][] = [];
    const load = loadQueue<string>(async (p) => {
      seen.push([...p]);
      if (seen.length === 1) throw new Error("offline");
    });
    await expect(load(["a"])).rejects.toThrow("offline");
    await load(["b"]);
    expect(seen[1].sort()).toEqual(["a", "b"]);
  });
});
