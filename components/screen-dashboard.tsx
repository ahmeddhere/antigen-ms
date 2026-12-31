"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight, ClipboardCheck, Inbox,
  Search, Send,
} from "@/components/icons";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { requestsToApprove, totalsByItem } from "@/lib/data";
import { TODAY, itemById, locById, placeKind, transfers, type Transfer } from "@/lib/model";
import { date, num } from "@/lib/format";
import { addMonths, localDay, monthRange, within } from "@/lib/range";
import { expiryGroups, lastReceived, onHandAt, placeRow, placesUnder, storesWithout } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { rangeText } from "./date-range-picker";
import { DashSummary } from "./dash-summary";
import { MonthPicker } from "./month-picker";
import { EmptyState, StatusBadge, type Tone } from "./common";
import { VVM } from "./vvm";
import { SlidePill, Swap } from "./motion";
import { moveTab } from "./tab-keys";
import { FilterMenu, Paged, optionsOf, useFilters, type FilterGroup } from "./data-table";

const statusTone: Record<Transfer["status"], Tone> = { RECEIVED: "success", RECEIVED_WITH_DISCREPANCY: "warning" };

type Tab = "places" | "stock" | "movements";

export default function DashboardScreen() {
  const { user, location, scope, version } = useSession();
  const { t } = useT();
  const [tabRaw, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  // one month at a time: this month so far (1st to today), or a past month in full; the ledger holds the last 12
  const thisYm = TODAY.slice(0, 7);
  const [ym, setYm] = useState(thisYm);
  // version: the running month ends today, and today moves on with a data load
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const range = useMemo(() => monthRange(ym), [ym, version]);
  const past = ym !== thisYm;
  if (!user || !location) return null;

  const isFacility = location.level === "FACILITY";
  // overview of every place in view: a facility sees its own store, a DCC or the region every store under it
  const stores = isFacility ? [location.id] : scope;
  const storeSet = new Set(stores);
  const tab: Tab = tabRaw ?? (isFacility ? "stock" : "places");
  const inStores = (id: string) => stores.includes(id);
  const storeName = (id: string) => (id === location.id ? t("dash.ownStore", { name: location.name }) : locById(id).name);
  /** up to three store names, then how many more */
  const names = (ids: string[]) => {
    const all = ids.map(storeName).sort((a, b) => a.localeCompare(b));
    return all.slice(0, 3).join(", ") + (all.length > 3 ? ` +${all.length - 3}` : "");
  };
  const totals = totalsByItem(stores)
    .filter((r) => r.item.type === "ANTIGEN")
    .map((r) => ({ ...r, doses: past ? onHandAt(storeSet, r.item.id, range.to) : r.doses, without: storesWithout(stores, r.item.id, range.to) }))
    // the item missing in most places first
    .sort((x, y) => y.without.length - x.without.length);
  const approvals = requestsToApprove(location.id);
  const hour = new Date().getHours();
  const hello = hour < 12 ? t("dash.morning") : hour < 17 ? t("dash.afternoon") : t("dash.evening");

  const dosesOf = (tr: Transfer) => tr.lines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);
  const itemNames = (tr: Transfer) => [...new Set(tr.lines.map((l) => itemById(l.itemId).name))].join(", ");

  // one row per place directly under this one (plus its own store): missing usage first, then the longest without a delivery
  const placeRows = isFacility
    ? []
    : placesUnder(location, storeSet)
        .map((p) => placeRow(p, range))
        .sort((x, y) => y.missing.length - x.missing.length || (x.received?.day ?? "").localeCompare(y.received?.day ?? "") || x.loc.name.localeCompare(y.loc.name));

  const tasks = [
    isFacility && { icon: ClipboardCheck, text: t("dash.task.usage"), href: "/usage", cta: t("dash.task.usageCta") },
    approvals.length > 0 && { icon: Inbox, text: t("dash.task.approve", { n: approvals.length }), href: "/transfers?tab=requests", cta: t("dash.task.approveCta") },
  ].filter(Boolean) as { icon: typeof Inbox; text: string; href: string; cta: string }[];

  // ---------- table ----------
  const movements = transfers
    .filter((tr) => (inStores(tr.fromId) || inStores(tr.toId)) && within(localDay(tr.dispatchedAt), range))
    .sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt));
  const needle = q.trim().toLowerCase();
  const has = (...s: string[]) => !needle || s.some((x) => x.toLowerCase().includes(needle));
  // one value per row and filter group, so the options and the test read the same thing
  type PlaceRow = (typeof placeRows)[number];
  const placeReport = (r: PlaceRow) => (r.missing.length ? "missing" : "done");
  const stockStatus = (r: (typeof totals)[number]) => (r.without.length === stores.length ? "out" : "in");
  const direction = (tr: Transfer) => [inStores(tr.toId) && "in", inStores(tr.fromId) && "out"].filter(Boolean) as string[];

  const placeShown = placeRows.filter((r) => has(r.loc.name) && pass("reporting", placeReport(r)));
  const stockRows = totals.filter((r) => has(r.item.name) && pass("status", stockStatus(r)));
  const moveRows = movements.filter(
    (tr) => has(tr.ref, locById(tr.fromId).name, locById(tr.toId).name, itemNames(tr)) && pass("status", tr.status) && pass("direction", direction(tr)),
  );

  const filterGroups: Record<Tab, FilterGroup[]> = {
    places: [
      // missing usage is known for today only
      ...(past ? [] : [{ id: "reporting", label: t("filter.reporting"), options: optionsOf(placeRows, placeReport, (v) => (v === "missing" ? t("filter.notReported") : t("dash.allReported")), ["missing", "done"]) }]),
    ],
    stock: [{ id: "status", label: t("filter.status"), options: optionsOf(totals, stockStatus, (v) => (v === "out" ? t("stock.out") : t("filter.inStock")), ["out", "in"]) }],
    movements: [
      { id: "status", label: t("filter.status"), options: optionsOf(movements, (tr) => tr.status, (v) => t(`status.${v}`), ["RECEIVED", "RECEIVED_WITH_DISCREPANCY"]) },
      {
        id: "direction",
        label: t("filter.direction"),
        options: (["in", "out"] as const)
          .map((d) => ({ value: d, label: t(`filter.${d}`), n: movements.filter((tr) => direction(tr).includes(d)).length }))
          .filter((o) => o.n > 0),
      },
    ],
  };

  const tabs: { id: Tab; label: string; n?: number }[] = [
    ...(isFacility ? [] : [{ id: "places" as const, label: t("dash.places"), n: placeRows.length }]),
    { id: "stock", label: isFacility ? t("dash.stockMine") : t("dash.stockScope") },
    { id: "movements", label: t("dash.movements"), n: movements.length },
  ];
  const FirstIcon = tasks[0]?.icon;
  return (
    <div className="space-y-6">
      {/* header: greeting and place left; the month right (data updates live, no refresh needed) */}
      <div className="swap-in flex flex-wrap items-end justify-between gap-4 px-2 pt-2 text-white">
        <div className="min-w-0 space-y-1">
          <h1 className="text-[30px] leading-[1.1] font-[650] tracking-[-0.03em] text-pretty sm:text-[40px]">
            {hello}, {user.name.split(" ")[0]}
          </h1>
          <p className="text-[15px] text-[#d3dcee] tabular">
            {location.name}
            {location.parentId ? ` · ${locById(location.parentId).name}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MonthPicker
            value={ym}
            min={addMonths(thisYm, -11)}
            max={thisYm}
            onChange={(m) => {
              setYm(m);
              setFilters({});
            }}
          />
          {tasks[0] && FirstIcon && (
            <Button asChild variant="ghost" className="btn-gold hover:text-[#1f3a6e]">
              <Link href={tasks[0].href}>
                <FirstIcon aria-hidden />
                {tasks[0].cta}
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* needs you today: one line per open task, each a link to where it is done */}
      {tasks.length > 0 && (
        <section
          aria-label={t("dash.needsYou")}
          className="swap-in glass flex flex-col gap-1 rounded-[26px] p-2 sm:flex-row sm:items-center sm:gap-2"
        >
          <p className="px-3 py-1.5 text-sm font-[650] whitespace-nowrap">{t("dash.needsYou")}</p>
          <ul className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:flex-wrap">
            {tasks.map((task) => {
              const Icon = task.icon;
              return (
                <li key={task.href} className="min-w-0">
                  <Link
                    href={task.href}
                    className="group flex items-center min-h-11 gap-2.5 rounded-[20px] bg-white/12 px-3 py-1.5 text-sm transition-colors hover:bg-white/20 focus-visible:bg-white/20 focus-visible:outline-none"
                  >
                    <span className="nav-tile">
                      <Icon aria-hidden />
                    </span>
                    <span className="min-w-0 truncate">{task.text}</span>
                    <ArrowRight className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* the light page starts behind the first row of cards */}
      <div className="shore mt-36" aria-hidden />

      {/* one summary: stock and flows per item, then the chart */}
      <section className="swap-in space-y-4">
        <h2 className="sr-only">{t("dash.summary")}</h2>
        <DashSummary root={location} stores={stores} range={range} />
      </section>

      {/* tabbed table */}
      <section className="swap-in overflow-hidden rounded-[22px] border border-rim bg-card shadow-card">
        {/* pill tabs, same shape as the chart switcher above */}
        <div className="border-b px-4 pt-4 pb-3 sm:px-5">
          <div className="relative flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-full bg-muted p-1 shadow-[inset_0_1px_3px_rgba(15,28,56,.14)] [scrollbar-width:none]" role="tablist" aria-label={t("nav.dashboard")} onKeyDown={moveTab}>
            <SlidePill className="bg-card shadow-[0_3px_10px_-3px_rgba(15,28,56,.35)] dark:bg-[#2b4475]" />
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                role="tab"
                id={`dash-tab-${tb.id}`}
                aria-controls="dash-panel"
                aria-selected={tab === tb.id}
                tabIndex={tab === tb.id ? 0 : -1}
                onClick={() => {
                  setTab(tb.id);
                  setFilters({});
                }}
                className={cn(
                  "relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  tab === tb.id && "text-foreground",
                )}
              >
                {tb.label}
                {tb.n ? (
                  <span
                    className={cn(
                      "min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold tabular transition-colors",
                      tab === tb.id ? "bg-muted text-foreground dark:bg-white/15" : "text-muted-foreground",
                    )}
                  >
                    {tb.n}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("cmd.search")} aria-label={t("cmd.search")} className="pl-8" />
            </div>
            <FilterMenu groups={filterGroups[tab]} value={filters} onChange={setFilters} />
          </div>
        </div>

        <div role="tabpanel" id="dash-panel" aria-labelledby={`dash-tab-${tab}`}>
        <Swap on={tab}>
          {tab === "places" &&
            (placeShown.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
            <Paged rows={placeShown}>{(page) => (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t("col.place")}</TableHead>
                  <TableHead>{t("col.lastReceived")}</TableHead>
                  <TableHead>{t("col.lastUsage")}</TableHead>
                  {/* missing usage is known for today only, so a past month leaves it out */}
                  {!past && <TableHead>{t("col.reporting")}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.map((r) => (
                  <TableRow key={r.loc.id} className="h-16">
                    <TableCell>
                      <p className="font-medium">{r.own ? t("dash.ownStore", { name: r.loc.name }) : r.loc.name}</p>
                      <p className="text-xs text-muted-foreground">{placeKind(t, r.loc)}</p>
                    </TableCell>
                    <TableCell>
                      {r.received ? (
                        <>
                          <p className="font-medium tabular">{date(r.received.day)}</p>
                          <p className="max-w-56 text-xs whitespace-normal! text-muted-foreground">{r.received.items.map((id) => itemById(id).name).join(", ")}</p>
                        </>
                      ) : (
                        <span className="text-muted-foreground">{t("dash.never")}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {r.used ? <span className="font-medium tabular">{date(r.used)}</span> : <span className="text-muted-foreground">{t("dash.never")}</span>}
                    </TableCell>
                    {!past && (
                      <TableCell>
                        {r.missing.length ? (
                          <>
                            <StatusBadge tone="warning">{r.single ? t("filter.notReported") : t("dash.notReported", { n: r.missing.length })}</StatusBadge>
                            {!r.single && (
                              <p className="mt-1 max-w-64 text-xs whitespace-normal! text-muted-foreground">{names(r.missing)}</p>
                            )}
                          </>
                        ) : r.own ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <StatusBadge tone="success">{r.single ? t("dash.reported") : t("dash.allReported")}</StatusBadge>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            )}</Paged>
            ))}

          {/* only what the cards above do not say: which places have none, and what expires first */}
          {tab === "stock" &&
            (stockRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Paged rows={stockRows}>{(page) => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="lg:w-[22%]">{t("col.antigen")}</TableHead>
                    <TableHead>{isFacility ? t("col.lastReceived") : t("col.placesWithStock")}</TableHead>
                    {!past && <TableHead className="lg:w-[28%]">{t("col.nearestExpiry")}</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.map(({ item, doses, without }) => {
                    const expiry = past ? [] : expiryGroups(storeSet, item.id);
                    const got = isFacility ? lastReceived(storeSet, item.id, range.to) : null;
                    const have = stores.length - without.length;
                    return (
                      <TableRow key={item.id} className="h-16">
                        <TableCell className="font-medium">{item.name}</TableCell>
                        <TableCell>
                          {isFacility ? (
                            got ? (
                              <>
                                <p className="font-medium tabular">{date(got.day)}</p>
                                <p className="text-xs text-muted-foreground tabular">{t("dash.nDoses", { n: num(got.doses) })}</p>
                              </>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )
                          ) : have === 0 ? (
                            <StatusBadge tone="danger">{t("dash.noPlaceHas")}</StatusBadge>
                          ) : (
                            <>
                              <div className="flex items-center gap-3">
                                <span className="font-medium whitespace-nowrap tabular">{t("dash.nOfPlaces", { n: have, total: stores.length })}</span>
                                <Progress value={(have / stores.length) * 100} className="hidden h-1.5 max-w-40 flex-1 bg-warning-soft md:block" aria-label={t("col.placesWithStock")} />
                              </div>
                              {without.length > 0 && (
                                <p className="mt-0.5 max-w-64 text-xs whitespace-normal! text-warning lg:max-w-full">
                                  {t("dash.noneIn", { places: names(without) })}
                                </p>
                              )}
                            </>
                          )}
                        </TableCell>
                        {!past && (
                          <TableCell>
                            {expiry.length > 0 ? (
                              <div className="space-y-1.5">
                                {expiry.map((e) => (
                                  <div key={e.expiry}>
                                    <VVM expiry={e.expiry} />
                                    <p className="max-w-64 pl-[18px] text-xs whitespace-normal! text-muted-foreground tabular">
                                      {e.doses === doses ? t("dash.allDoses") : t("dash.nDoses", { n: num(e.doses) })}
                                      {e.urgent && !isFacility && <> · {names(e.stores)}</>}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            ) : isFacility ? (
                              <StatusBadge tone="danger">{t("stock.out")}</StatusBadge>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              )}</Paged>
            ))}

          {tab === "movements" &&
            (movements.length === 0 ? (
              <EmptyState icon={Send} title={t("dash.noMovements")} description={rangeText(range)} />
            ) : moveRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Paged rows={moveRows}>{(page) => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>{t("col.from")}</TableHead>
                    <TableHead>{t("col.to")}</TableHead>
                    <TableHead>{t("col.items")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("col.doses")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("col.dispatched")}</TableHead>
                    <TableHead>{t("col.status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.map((tr) => (
                    <TableRow key={tr.id} className="h-14">
                      <TableCell className="max-w-44 truncate" title={locById(tr.fromId).name}>{locById(tr.fromId).name}</TableCell>
                      <TableCell className="max-w-44 truncate" title={locById(tr.toId).name}>{locById(tr.toId).name}</TableCell>
                      <TableCell className="max-w-56 truncate text-sm" title={itemNames(tr)}>{itemNames(tr)}</TableCell>
                      <TableCell className="hidden tabular sm:table-cell">{num(dosesOf(tr))}</TableCell>
                      <TableCell className="hidden whitespace-nowrap text-muted-foreground tabular md:table-cell">{date(localDay(tr.dispatchedAt))}</TableCell>
                      <TableCell>
                        <StatusBadge tone={statusTone[tr.status]}>{t(`status.${tr.status}`)}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              )}</Paged>
            ))}

        </Swap>
        </div>
      </section>
    </div>
  );
}
