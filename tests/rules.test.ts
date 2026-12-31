import { describe, expect, it } from "vitest";
import { fefoLot, lotsOf, totalsByItem } from "@/lib/data";
import { onHandAt } from "@/lib/dash";
import { loadLive } from "@/lib/live";
import { TODAY } from "@/lib/model";
import { en } from "@/lib/messages/en";
import { so } from "@/lib/messages/so";
import { addDays, lastDayOf, monthBefore, monthRange } from "@/lib/range";
import { csvCell } from "@/lib/utils";
import { fakeDb, seed } from "./fake-db";

describe("stock", () => {
  it("offers the lot that expires first and skips expired ones", async () => {
    const t = seed(TODAY);
    t.batches = [
      { id: 1, item_id: 1, lot: "LATE", expiry: "2099-01-01" },
      { id: 2, item_id: 1, lot: "SOON", expiry: addDays(TODAY, 30) },
      { id: 3, item_id: 1, lot: "GONE", expiry: addDays(TODAY, -1) },
    ];
    t.stock_balance = t.batches.map((b) => ({ location_id: 1, batch_id: b.id, qty: 20 }));
    await loadLive(fakeDb(t).sb, { who: "fefo", locationId: 1 });
    expect(fefoLot("1", "1")?.lot).toBe("SOON");
    expect(lotsOf("1").map((l) => l.lot)).toEqual(["GONE", "SOON", "LATE"]);
    expect(totalsByItem(["1"])[0].doses).toBe(60);
  });
  it("walks stock back to a past day", async () => {
    await loadLive(fakeDb(seed(TODAY)).sb, { who: "back", locationId: 1 });
    expect(onHandAt(new Set(["1"]), "1", TODAY)).toBe(400);
    expect(onHandAt(new Set(["1"]), "1", addDays(TODAY, -1))).toBe(0);
  });
});

describe("dates", () => {
  it("knows month ends and compares like with like", () => {
    expect(lastDayOf("2028-02")).toBe("2028-02-29");
    expect(monthRange("2026-11", "2026-12-15")).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(monthBefore({ from: "2026-03-01", to: "2026-03-30" })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });
});

it("CSV cells cannot run as formulas", () => {
  expect(csvCell("=1+1")).toBe(`"'=1+1"`);
  expect(csvCell('a "b"')).toBe('"a ""b"""');
  expect(csvCell(-5)).toBe('"-5"');
});

it("both languages have the same texts and the same {values}", () => {
  const vars = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
  expect(Object.keys(so).sort()).toEqual(Object.keys(en).sort());
  const e = en as Record<string, string>, s = so as Record<string, string>;
  expect(Object.keys(e).filter((k) => vars(e[k]).join() !== vars(s[k]).join())).toEqual([]);
});
