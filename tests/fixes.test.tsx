// @vitest-environment jsdom
// One test per fault found in the December 2026 investigation (the database side is in supabase/tests/stock_rules_test.sql).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PeriodsScreen } from "@/components/screen-admin";
import { DistributionScreen } from "@/components/screen-distribution";
import ReportsScreen from "@/components/screen-reports";
import UsageScreen from "@/components/screen-usage";
import { TooltipProvider } from "@/components/ui/tooltip";
import { placeRow } from "@/lib/dash";
import { errText, maybeDone } from "@/lib/errors";
import { I18nProvider } from "@/lib/i18n";
import { loadLive } from "@/lib/live";
import { en } from "@/lib/messages/en";
import { TODAY, dayChanged, locById, trend } from "@/lib/model";
import { addDays } from "@/lib/range";
import { fakeDb, seed } from "./fake-db";

const h = vi.hoisted(() => ({
  place: "1",
  reload: vi.fn(async () => {}),
  rpcs: [] as { name: string; args: Record<string, unknown> }[],
  tables: {} as Record<string, unknown>,
  rpc: (() => ({ data: [], error: null })) as (name: string) => unknown,
}));

/** every filter returns the same query; awaiting it gives the table's answer */
function query(answer: unknown): unknown {
  const q: unknown = new Proxy({}, {
    get: (_, k) => (k === "then" ? (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok) : () => q),
  });
  return q;
}
vi.mock("@/lib/supabase/client", () => ({
  supabaseBrowser: () => ({
    from: (t: string) => query(h.tables[t] ?? { data: [], error: null }),
    rpc: (name: string, args: Record<string, unknown>) => {
      h.rpcs.push({ name, args });
      return query(h.rpc(name));
    },
  }),
}));
vi.mock("@/lib/session", () => ({
  useSession: () => ({
    ready: true, version: 1, loadError: null, can: () => true, reload: h.reload,
    user: { id: "u1", name: "Test Person", role: "REGION", locationId: h.place, active: true },
    location: locById(h.place), scope: ["1", "2", "3", "4"],
  }),
}));

const show = (ui: React.ReactNode) => render(<I18nProvider><TooltipProvider>{ui}</TooltipProvider></I18nProvider>);
const t = (key: string, vars: Record<string, string | number> = {}) =>
  Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), (en as Record<string, string>)[key] ?? key);
const saves = () => h.rpcs.filter((r) => r.name !== "rpc_report_stock" && r.name !== "rpc_report_distribution");

function data() {
  const s = seed(TODAY);
  const place = (id: number, name: string, parent_id: number, level: string) => ({ id, name, parent_id, level, facility_type: null, ownership: null, is_active: true });
  s.locations.push(place(3, "DCC A", 1, "DCC"), place(4, "Health post", 3, "FACILITY"));
  s.batches.push({ id: 2, item_id: 1, lot: "OLD", expiry: TODAY });
  s.stock_balance.push({ location_id: 2, batch_id: 2, qty: 60 });
  return s;
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.animate = (() => ({ cancel() {} })) as never;
  Element.prototype.scrollIntoView = () => {};
});
let n = 0;
beforeEach(async () => {
  h.place = "1";
  h.rpcs.length = 0;
  h.tables = { stock_transactions: { data: null, error: null } };
  h.rpc = () => ({ data: [], error: null });
  h.reload.mockClear();
  localStorage.clear();
  await loadLive(fakeDb(data()).sb, { who: `fix${n++}`, locationId: 1 });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** a button in a pop-up ignores taps in its first 400 ms (components/ui/button.tsx) */
const settle = () => act(async () => void (await new Promise((ok) => setTimeout(ok, 450))));
const typed = (row: object) => localStorage.setItem(`epi.usage.2.${TODAY}`, JSON.stringify({ 1: { good: 0, openVial: 0, vvm: 0, expired: 0, broken: 0, ...row } }));
async function openUsage() {
  h.place = "2";
  show(<UsageScreen />);
  fireEvent.click(screen.getByRole("button", { name: t("use.continueDraft") }));
  await screen.findByRole("dialog");
}

it("usage: stock that expires today is not counted as usable", async () => {
  typed({ good: 41 });
  await openUsage();
  expect(screen.getByText(t("use.overStock", { n: 40 }))).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: t("use.next") }).disabled).toBe(true);
});

it("usage: expired waste is checked against expired stock only", async () => {
  typed({ expired: 61 });
  await openUsage();
  expect(screen.getByText(t("use.overExpired", { n: 60 }))).toBeTruthy();
  cleanup();
  typed({ good: 40, expired: 60 });
  await openUsage();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: t("use.next") }).disabled).toBe(false);
});

it("usage: numbers typed before midnight are not saved as the next day's", async () => {
  typed({ good: 5 });
  await openUsage();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: t("use.next") }));
  await settle();
  vi.useFakeTimers({ now: Date.parse(`${addDays(TODAY, 1)}T09:00:00Z`), toFake: ["Date"] });
  expect(dayChanged()).toBe(true);
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: t("use.submit") })));
  expect(saves()).toEqual([]);
  expect(h.reload).toHaveBeenCalledOnce();
});

it("a data load moves TODAY to the new day", async () => {
  const before = TODAY;
  vi.useFakeTimers({ now: Date.parse(`${addDays(before, 1)}T09:00:00Z`), toFake: ["Date"] });
  await loadLive(fakeDb(data()).sb, { who: "next-day", locationId: 1 });
  expect(TODAY).toBe(addDays(before, 1));
  vi.useRealTimers();
  await loadLive(fakeDb(data()).sb, { who: "back-again", locationId: 1 });
  expect(TODAY).toBe(before);
});

it("late usage: the region sees facilities under its DCCs too", () => {
  show(<UsageScreen />);
  fireEvent.mouseDown(screen.getByRole("tab", { name: t("use.tabLate") }), { button: 0 });
  expect(screen.queryByText(t("use.lateNoFacilities"))).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Hodan", "Health post"]);
});

it("a deleted delivery is no longer the last one, and takes its amount back", async () => {
  const s = data();
  const row = (id: number, qty: number) => ({ id, location_id: 1, batch_id: 1, period: TODAY.slice(0, 7), tran_date: TODAY, movement: "RECEIVED", qty });
  s.stock_ledger = [row(1, 100), row(2, -100)];
  await loadLive(fakeDb(s).sb, { who: "deleted", locationId: 1 });
  expect(placeRow({ loc: locById("1"), own: true, stores: new Set(["1"]) }, { from: TODAY, to: TODAY }).received).toBeNull();
  expect(trend.at(-1)?.received).toBe(0);
});

it("report remarks: saved only when changed", async () => {
  h.tables.report_remarks = { data: [{ item_id: 1, remark: "checked" }], error: null };
  show(<ReportsScreen />);
  const box = await screen.findByDisplayValue("checked");
  fireEvent.blur(box);
  expect(saves()).toEqual([]);
  fireEvent.change(box, { target: { value: "counted again" } });
  await act(async () => void fireEvent.blur(box));
  expect(saves()).toMatchObject([{ name: "rpc_remark_save", args: { p_remark: "counted again" } }]);
  await act(async () => void fireEvent.blur(box));
  expect(saves()).toHaveLength(1);
});

it("report remarks: locked when they could not be loaded", async () => {
  h.tables.report_remarks = { data: null, error: { message: "Failed to fetch" } };
  show(<ReportsScreen />);
  const box = await screen.findByLabelText<HTMLInputElement>(`${t("r1.remark")} BCG`);
  await screen.findByRole("alert");
  expect(box.disabled).toBe(true);
});

it("closing the month that is still running gives a warning", async () => {
  show(<PeriodsScreen />);
  await waitFor(() => expect(screen.getByText(/is not over/)).toBeTruthy());
});

it("monthly distribution: a send without an answer is repeated with the same reference", async () => {
  localStorage.setItem("epi.dist.sheet", JSON.stringify({ all: { 1: 1 }, cells: {}, off: ["3"] }));
  const send = async () => {
    fireEvent.click(screen.getAllByRole("button", { name: /send/i }).at(-1)!);
    const dialog = await screen.findByRole("dialog");
    await settle();
    await act(async () => void fireEvent.click([...dialog.querySelectorAll("button")].find((b) => /send/i.test(b.textContent ?? ""))!));
  };
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  h.rpc = () => ({ data: null, error: { message: "TypeError: Failed to fetch" } });
  show(<DistributionScreen />);
  await send();
  h.rpc = () => ({ data: null, error: { message: "NOT_YOUR_CHILD", code: "P0001" } });
  await send();
  await send();
  log.mockRestore();
  const refs = saves().map((r) => r.args.p_batch_ref);
  expect(refs).toHaveLength(3);
  expect(refs[1]).toBe(refs[0]);
  expect(refs[2]).not.toBe(refs[1]);
});

it("server errors name the item or document", () => {
  const e = (message: string, details: string) => ({ message, details, code: "P0001" });
  expect(errText(t, e("ALREADY_SENT", "TR-7"))).toContain("TR-7");
  expect(errText(t, e("OVER_APPROVED", "Penta"))).toContain("Penta");
  expect(errText(t, e("ITEM_USED", "Penta"))).toContain("stays active");
  expect(errText(t, e("NOT_IN_STOCK_THEN", '{"location_id":1,"item_id":1}'))).toContain("BCG");
  expect(errText(t, e("NOT_IN_STOCK_THEN", '{"location_id":1,"batch_id":1}'))).toContain("BCG");
  expect([maybeDone({ message: "Failed to fetch" }), maybeDone(e("ALREADY_SENT", "TR-7"))]).toEqual([true, false]);
});
