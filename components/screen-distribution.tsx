"use client";
import { useEffect, useState } from "react";
import { Copy, Loader2, Search, Send } from "@/components/icons";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { STOCK_PARTS, locCodeOf, locDb } from "@/lib/live";
import { allRows } from "@/lib/paging";
import { errText, maybeDone } from "@/lib/errors";
import { readStored, writeStored } from "@/lib/store";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { lotsOf } from "@/lib/data";
import { antigens, batchById, childrenOf, daysUntil, followTotals, isTiedDiluent, itemById, items, regionId, TODAY, type Location } from "@/lib/model";
import { monthLabel, num } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageHeader, toCount } from "./common";
import { FormFooter, packsOf } from "./screen-transfers";

type Row = Record<string, number>;
/**
 * all: the vials every ticked place gets; cells: a place's own number where it differs; off: places left out;
 * unsure: places whose last send got no answer, with its reference, so sending again counts once
 */
type Sheet = { all: Row; cells: Record<string, Row>; off: string[]; unsure?: Record<string, string> };

const KEY = "epi.dist.sheet";
const OLD_PLANS = "epi.dist.plans";
const blank = (): Sheet => ({ all: {}, cells: {}, off: [] });

/** the sheet as it was left on this device; the first time, the newest draft of the old distribution list */
function loadSheet(): Sheet {
  try {
    const kept = readStored(KEY);
    if (kept) return { ...blank(), ...JSON.parse(kept) };
    const old = JSON.parse(readStored(OLD_PLANS) ?? "[]").find((p: { status: string }) => p.status === "draft");
    if (!old) return blank();
    const cells: Sheet["cells"] = {};
    for (const p of Object.keys(old.grid ?? {})) cells[p] = { ...old.grid[p], ...old.fixed?.[p] };
    const chosen: string[] = old.chosen ?? [];
    return { all: { ...old.base, ...old.baseFix }, cells, off: childrenOf(regionId()).filter((l) => !chosen.includes(l.id)).map((l) => l.id) };
  } catch {
    return blank();
  }
}

const isAntigen = (i: string) => antigens.some((a) => a.id === i);
/** the vials of one item a place gets; diluents and linked accessories follow its vaccines unless typed over */
function valueOf(s: Sheet, p: string, i: string, follows: boolean): number {
  const own = s.cells[p]?.[i];
  if (own !== undefined) return own;
  if (!follows) return s.all[i] ?? 0;
  // a number typed for all places fits only the places that also take the shared vaccine numbers
  const ownVaccines = Object.keys(s.cells[p] ?? {}).some(isAntigen);
  // (0 means "do not send it", and that fits all of them)
  if (s.all[i] !== undefined && (!ownVaccines || s.all[i] === 0)) return s.all[i];
  return followTotals(antigens.map((a) => ({ antigenId: a.id, vials: valueOf(s, p, a.id, false) }))).get(i)?.packs ?? 0;
}

type Past = { month: string; rows: Record<string, Row> };
/** what the region store sent to each place, per month, newest month first */
function useSentByMonth() {
  const { version } = useSession();
  const [past, setPast] = useState<Past[]>([]);
  useEffect(() => {
    let live = true;
    const from = new Date(Date.parse(TODAY) - 190 * 86_400_000).toISOString().slice(0, 10);
    const region = locDb(regionId());
    allRows<{ to_location_id: number; tran_date: string; lines: { batch_id: number; vials: number }[] }>((a, b) =>
      supabaseBrowser()
        .from("stock_transactions")
        .select("to_location_id, tran_date, lines:stock_transaction_lines(batch_id, vials)")
        .eq("type", "TRANSFER")
        .eq("from_location_id", region)
        .neq("status", "CANCELLED")
        .gte("tran_date", from)
        .order("tran_date", { ascending: false })
        .order("id", { ascending: false })
        .range(a, b),
    )
      .then((data) => {
        if (!live) return;
        const months = new Map<string, Past["rows"]>();
        for (const tr of data) {
          const place = locCodeOf(tr.to_location_id);
          if (!place) continue;
          const month = tr.tran_date.slice(0, 7);
          if (!months.has(month)) months.set(month, {});
          const row = (months.get(month)![place] ??= {});
          for (const l of tr.lines) {
            const item = batchById(String(l.batch_id)).itemId;
            if (item) row[item] = (row[item] ?? 0) + l.vials;
          }
        }
        setPast([...months].map(([month, rows]) => ({ month, rows })));
      })
      .catch((e) => console.error("past months load failed:", e));
    return () => {
      live = false;
    };
  }, [version]);
  return past;
}

/** its own page in the sidebar (/distribution): one sheet, places down and items across, sent to every ticked place at once */
export function DistributionScreen() {
  const { location } = useSession();
  const { t } = useT();
  if (!location) return null;
  return (
    <div>
      <PageHeader title={t("dist.title")} description={t("dist.sub")} />
      <DistributionSheet />
    </div>
  );
}

/** how many doses (or pieces, for accessories) a number of vials or boxes is */
function useUnits() {
  const { t } = useT();
  return {
    packs: (i: string, n: number) => `${num(n)} ${t({ vial: "unit.vials", box: "unit.boxes" }[itemById(i).packUnit] ?? "unit.pcs")}`,
    base: (i: string, n: number) => `${num(n * itemById(i).packSize)} ${t(itemById(i).baseUnit === "dose" ? "unit.doses" : "unit.pcs")}`,
  };
}

/** one number of the sheet, with the doses it makes under it; Enter goes down to the next place, like a spreadsheet */
function SheetInput({ value, own, bad, disabled, label, col, onChange }: { value: number; own?: boolean; bad?: boolean; disabled?: boolean; label: string; col: string; onChange: (v: number) => void }) {
  const units = useUnits();
  return (
    <>
    <Input
      inputMode="numeric"
      aria-label={label}
      aria-invalid={bad || undefined}
      disabled={disabled}
      data-col={col}
      value={value || ""}
      placeholder={own ? "0" : undefined}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(toCount(e.target.value))}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const list = [...document.querySelectorAll<HTMLInputElement>(`input[data-col="${col}"]:not(:disabled)`)];
        list[list.indexOf(e.currentTarget) + (e.shiftKey ? -1 : 1)]?.focus();
      }}
      className={cn("h-9 w-full min-w-16 px-2.5 text-right tabular", own ? "font-semibold" : "text-muted-foreground")}
    />
    {/* the line keeps its height while empty, so the rows do not jump */}
    <span className="mt-0.5 block h-4 pr-2.5 text-right text-xs whitespace-nowrap text-muted-foreground tabular">{value > 0 && units.base(col, value)}</span>
    </>
  );
}

function DistributionSheet() {
  const { t } = useT();
  const { reload } = useSession();
  const units = useUnits();
  const [sheet, setSheetState] = useState<Sheet>(loadSheet);
  const [showFollow, setShowFollow] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const past = useSentByMonth();
  const month = TODAY.slice(0, 7);
  const last = past.find((p) => p.month < month);
  const sentNow = past.find((p) => p.month === month)?.rows ?? {};

  // kept on this device while typing, so leaving the page loses nothing
  const setSheet = (next: Sheet) => {
    setSheetState(next);
    writeStored(KEY, JSON.stringify(next));
  };

  const places = childrenOf(regionId()).filter((l) => l.active);
  const ticked = places.filter((p) => !sheet.off.includes(p.id));
  // what can go out: whole vials of lots still in date
  const lots = lotsOf(regionId()).filter((l) => daysUntil(l.expiry) > 0);
  const have = (i: string) => lots.filter((l) => l.itemId === i).reduce((s, l) => s + packsOf(i, l.doses), 0);
  const followIds = new Set(followTotals(antigens.map((a) => ({ antigenId: a.id, vials: 1 }))).keys());
  // a follower the store has none of is left out (and named on the page), so it never stops the vaccines
  const leftOut = (p: string, i: string) => followIds.has(i) && have(i) === 0 && sheet.all[i] === undefined && sheet.cells[p]?.[i] === undefined;
  const value = (p: string, i: string) => (leftOut(p, i) ? 0 : valueOf(sheet, p, i, followIds.has(i)));
  const total = (i: string) => ticked.reduce((s, p) => s + value(p.id, i), 0);
  // items in the store, and any item that has a number although the store has none (so it can be seen and changed)
  const direct = items.filter((i) => !followIds.has(i.id) && !isTiedDiluent(i) && (have(i.id) > 0 || total(i.id) > 0));
  const followers = items.filter((i) => followIds.has(i.id) && (have(i.id) > 0 || total(i.id) > 0));
  const all = [...direct, ...followers];
  const none = items.filter((i) => ticked.some((p) => leftOut(p.id, i.id) && valueOf(sheet, p.id, i.id, true) > 0));
  const noneNote = none.length > 0 && <p className="text-sm text-warning">{t("dist.noneLeft", { items: none.map((i) => i.name).join(", ") })}</p>;
  const short = all.filter((i) => total(i.id) > have(i.id));
  const followOpen = showFollow || followers.some((f) => short.includes(f));
  const columns = followOpen ? all : direct;
  const placeTotal = (p: string) => all.reduce((s, i) => s + value(p, i.id), 0);
  const sending = ticked.filter((p) => placeTotal(p.id) > 0);
  // the last column counts vaccine doses only: syringes and diluents are not doses
  const placeDoses = (p: string) => antigens.reduce((s, a) => s + value(p, a.id) * itemById(a.id).packSize, 0);
  const totalDoses = sending.reduce((s, p) => s + placeDoses(p.id), 0);
  const shown = places.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const empty = !Object.keys(sheet.all).length && !Object.keys(sheet.cells).length;

  /** the shared number of a column: what is typed, or for followers the suggestion for the shared vaccines */
  const allValue = (i: string) =>
    sheet.all[i] ?? (followIds.has(i) ? (followTotals(antigens.map((a) => ({ antigenId: a.id, vials: sheet.all[a.id] ?? 0 }))).get(i)?.packs ?? 0) : 0);
  // a number in the top row goes to every place, also over numbers typed before
  const setAll = (i: string, v: number) => {
    const cells = Object.fromEntries(
      Object.entries(sheet.cells).map(([p, row]) => [p, Object.fromEntries(Object.entries(row).filter(([k]) => k !== i))] as const).filter(([, row]) => Object.keys(row).length),
    );
    setSheet({ ...sheet, all: { ...sheet.all, [i]: v }, cells });
  };
  const setCell = (p: string, i: string, v: number) => setSheet({ ...sheet, cells: { ...sheet.cells, [p]: { ...sheet.cells[p], [i]: v } } });
  const tick = (p: string, on: boolean) => setSheet({ ...sheet, off: on ? sheet.off.filter((x) => x !== p) : [...sheet.off, p] });

  /** replaces the whole sheet, with a way back */
  const replaceSheet = (next: Sheet, text: string) => {
    const before = sheet;
    setSheet(next);
    toast.success(text, { action: { label: t("dist.undo"), onClick: () => setSheet(before) } });
  };
  function fillFrom(p: Past) {
    const next = blank();
    const got = places.filter((l) => p.rows[l.id]);
    next.off = places.filter((l) => !p.rows[l.id]).map((l) => l.id);
    // diluents and accessories are worked out again from the vaccines
    for (const it of items.filter((i) => !followIds.has(i.id) && !isTiedDiluent(i))) {
      const nums = got.map((l) => p.rows[l.id][it.id] ?? 0);
      if (!nums.some((n) => n > 0)) continue;
      if (nums.every((n) => n === nums[0])) next.all[it.id] = nums[0];
      else got.forEach((l, k) => ((next.cells[l.id] ??= {})[it.id] = nums[k]));
    }
    replaceSheet(next, t("dist.filledFrom", { month: monthLabel(p.month) }));
  }

  // one transfer per place, all sharing a batch_ref; lots split first-expiry-first
  async function send() {
    setConfirm(false);
    setBusy(true);
    const left = new Map(lots.map((l) => [l.batchId, packsOf(l.itemId, l.doses)]));
    const take = (itemId: string, vials: number) => {
      const out: { batch_id: number; vials: number }[] = [];
      for (const l of lots.filter((x) => x.itemId === itemId)) {
        if (vials <= 0) break;
        const n = Math.min(vials, left.get(l.batchId)!);
        if (n > 0) {
          out.push({ batch_id: Number(l.batchId), vials: n });
          left.set(l.batchId, left.get(l.batchId)! - n);
          vials -= n;
        }
      }
      return out;
    };
    const batchRef = crypto.randomUUID();
    const failed: string[] = [];
    const sent: string[] = [];
    const unsure: Record<string, string> = {};
    for (const p of sending) {
      const before = new Map(left);
      const lines = all.flatMap((it) => take(it.id, value(p.id, it.id)));
      const ref = sheet.unsure?.[p.id] ?? batchRef;
      let error: Parameters<typeof errText>[1];
      try {
        ({ error } = await supabaseBrowser().rpc("rpc_dispatch", { p_to: locDb(p.id), p_lines: lines, p_batch_ref: ref }));
      } catch (e) {
        error = { message: e instanceof Error ? e.message : String(e) };
      }
      if (!error) sent.push(p.id);
      else {
        failed.push(`${p.name}: ${errText(t, error)}`);
        if (maybeDone(error)) unsure[p.id] = ref;
      }
      if (!sent.includes(p.id)) before.forEach((v, k) => left.set(k, v));
    }
    if (sent.length) toast.success(t("dist.done", { n: sent.length }));
    if (Object.keys(unsure).length) failed.push(t("send.unsure"));
    if (failed.length) toast.error(failed.join("\n"), { duration: 15000 });
    // all went out: a clean sheet. Else the places that got theirs are unticked, so Send again reaches only the rest
    if (!failed.length) setSheet(blank());
    else setSheet({ ...sheet, off: [...new Set([...sheet.off, ...sent])], unsure });
    await reload(STOCK_PARTS);
    setBusy(false);
  }

  if (!all.length) return <Card className="py-0"><EmptyState icon={Send} title={t("dist.noStock")} description={t("dist.noStockSub")} /></Card>;

  const headCheck = ticked.length === places.length ? true : ticked.length ? "indeterminate" : false;
  const sentNote = (p: Location) => {
    const got = Object.entries(sentNow[p.id] ?? {}).filter(([, v]) => v > 0);
    const doses = got.reduce((s, [i, v]) => s + (isAntigen(i) ? v * itemById(i).packSize : 0), 0);
    return doses > 0 ? t("dist.sentThisMonth", { n: num(doses) }) : got.length ? t("dist.sentAlready") : "";
  };

  return (
    <>
      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:px-4">
          <p className="mr-auto text-sm text-muted-foreground">{t("dist.hint")}</p>
          {places.length > 8 && (
            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchPlaces")} aria-label={t("admin.searchPlaces")} className="pl-8" />
            </div>
          )}
          {!empty && <Button variant="ghost" disabled={busy} onClick={() => replaceSheet(blank(), t("dist.cleared"))}>{t("dist.clear")}</Button>}
          {last && (
            <Button variant="outline" disabled={busy} onClick={() => fillFrom(last)}>
              <Copy /> {t("dist.fillFrom", { month: monthLabel(last.month) })}
            </Button>
          )}
        </div>

        <Table style={{ minWidth: `${15 + columns.length * 7.5 + 5}rem` }}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="sticky left-0 z-[1] min-w-60">{t("col.place")}</TableHead>
              {columns.map((c) => {
                const left = have(c.id) - total(c.id);
                return (
                  <TableHead key={c.id} className="h-auto w-30 px-1.5 py-2 text-right whitespace-normal [&>span]:pr-2.5">
                    <span className="block leading-tight">{c.name}</span>
                    <span className={cn("block text-xs font-normal tabular", left < 0 ? "text-destructive" : "text-muted-foreground")}>
                      {left < 0 ? t("dist.missing", { n: units.packs(c.id, -left) }) : t("dist.left", { n: units.base(c.id, left) })}
                    </span>
                  </TableHead>
                );
              })}
              <TableHead className="w-20 text-right">{t("col.doses")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="bg-brand-soft hover:bg-brand-soft">
              <TableCell className="sticky left-0 z-[1] bg-brand-soft">
                <label className="flex cursor-pointer items-center gap-2.5 font-semibold">
                  <Checkbox checked={headCheck} disabled={busy} onCheckedChange={() => setSheet({ ...sheet, off: ticked.length === places.length ? places.map((p) => p.id) : [] })} aria-label={t("dist.selectAll")} />
                  {t("dist.allPlaces")}
                </label>
              </TableCell>
              {columns.map((c) => (
                <TableCell key={c.id} className="px-1.5">
                  <SheetInput col={c.id} own value={allValue(c.id)} disabled={busy} label={`${t("dist.allPlaces")} ${c.name}`} onChange={(v) => setAll(c.id, v)} />
                </TableCell>
              ))}
              <TableCell className="text-right font-semibold tabular">{totalDoses > 0 && num(totalDoses)}</TableCell>
            </TableRow>
            {shown.map((p) => {
              const on = !sheet.off.includes(p.id);
              return (
                <TableRow key={p.id} className="hover:bg-transparent">
                  <TableCell className="sticky left-0 z-[1] bg-card">
                    <label className="flex cursor-pointer items-center gap-2.5">
                      <Checkbox checked={on} disabled={busy} onCheckedChange={(v) => tick(p.id, v === true)} />
                      <span className={cn("min-w-0", !on && "opacity-50")}>
                        <span className="block font-medium whitespace-normal">{p.name}</span>
                        {sentNote(p) && <span className="block text-xs whitespace-normal text-muted-foreground">{sentNote(p)}</span>}
                      </span>
                    </label>
                  </TableCell>
                  {columns.map((c) => (
                    <TableCell key={c.id} className="px-1.5">
                      <SheetInput
                        col={c.id}
                        value={on ? value(p.id, c.id) : 0}
                        own={sheet.cells[p.id]?.[c.id] !== undefined}
                        bad={on && short.includes(c) && value(p.id, c.id) > 0}
                        disabled={!on || busy}
                        label={`${p.name} ${c.name}`}
                        onChange={(v) => setCell(p.id, c.id, v)}
                      />
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-medium tabular">{on && placeDoses(p.id) > 0 && num(placeDoses(p.id))}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {!shown.length && <EmptyState title={t("table.noMatch")} />}

        {(followOpen || followers.some((f) => total(f.id) > 0)) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-2.5 text-sm">
            <p className="mr-auto min-w-0">
              <span className="text-muted-foreground">{t("dist.goesAlong")}</span>{" "}
              {followers.filter((f) => total(f.id) > 0).map((f) => `${f.name} ${units.packs(f.id, total(f.id))}`).join(", ")}
            </p>
            {!followers.some((f) => short.includes(f)) && (
              <Button variant="ghost" size="sm" aria-expanded={followOpen} onClick={() => setShowFollow(!showFollow)}>
                {t(followOpen ? "dist.hideFollow" : "dist.showFollow")}
              </Button>
            )}
          </div>
        )}
        {noneNote && <div className="border-t px-4 py-2.5">{noneNote}</div>}
        {short.length > 0 && (
          <ul role="alert" className="border-t px-4 py-2.5 text-sm text-destructive">
            {short.map((i) => <li key={i.id}>{t("dist.short", { item: i.name, total: units.packs(i.id, total(i.id)), have: units.packs(i.id, have(i.id)) })}</li>)}
          </ul>
        )}

        <FormFooter
          left={<p className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">{t("dist.note")}</p>}
          stats={null}
        >
          <Button disabled={!sending.length || short.length > 0 || busy} onClick={() => setConfirm(true)}>
            {busy ? <Loader2 className="animate-spin" /> : <Send />}
            {sending.length ? t("dist.dispatch", { n: sending.length }) : t("tr.send")}
          </Button>
        </FormFooter>
      </Card>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("dist.confirmTitle", { n: sending.length })}</DialogTitle>
            <DialogDescription>{t("dist.confirmBody")}</DialogDescription>
          </DialogHeader>
          <p className="text-sm">{sending.map((p) => p.name).join(", ")}</p>
          <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">
            {all.filter((i) => total(i.id) > 0).map((i) => (
              <li key={i.id} className="flex justify-between gap-3 px-3 py-2">
                <span>{i.name}</span>
                <span className="text-right tabular">
                  <span className="font-medium">{units.packs(i.id, total(i.id))}</span>
                  <span className="text-muted-foreground"> · {units.base(i.id, total(i.id))}</span>
                </span>
              </li>
            ))}
          </ul>
          {noneNote}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>{t("action.cancel")}</Button>
            <Button onClick={send}>{t("dist.dispatch", { n: sending.length })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
