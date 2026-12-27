"use client";
// The chosen month at a glance: one card per item (never a total across items), then one chart that ranks places for one item.
import { useState, type CSSProperties } from "react";
import { ChartArea, ChartColumn, ChartLine, ChartPie, type IconType } from "@/components/icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/lib/i18n";
import { TODAY, antigens, flows, items, type Item, type Location } from "@/lib/model";
import { monthLong, num } from "@/lib/format";
import { addDays, daysIn, delta, monthBefore } from "@/lib/range";
import { flowTotal, onHandAt, rankPlaces, type Metric, type RankMetric, type Span } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { SlidePill, Swap } from "./motion";

/** one color per figure, the same on the cards and in the chart */
const COLOR = { onHand: "var(--chart-3)", used: "var(--chart-1)", received: "var(--chart-3)", wasted: "var(--chart-2)" } as const;

/** on hand, used and wasted as a ring; every part that is not zero stays wide enough to see */
function StockRing({ onHand, used, wasted }: { onHand: number; used: number; wasted: number }) {
  const parts = [
    { v: onHand, color: COLOR.onHand },
    { v: used, color: COLOR.used },
    { v: wasted, color: COLOR.wasted },
  ].filter((p) => p.v > 0);
  const total = parts.reduce((s, p) => s + p.v, 0);
  const widths = parts.map((p) => Math.max(3.4, (p.v / total) * 100));
  const sum = widths.reduce((s, w) => s + w, 0);
  const at = (r: number, a: number) => `${(50 + r * Math.sin(a)).toFixed(2)} ${(50 - r * Math.cos(a)).toFixed(2)}`;
  // each slice is drawn a little small; a round outline in the same color fills it back, which gives soft corners
  const slice = (i: number) => {
    const a = (widths.slice(0, i).reduce((s, w) => s + w, 0) / sum) * 2 * Math.PI;
    const b = a + (widths[i] / sum) * 2 * Math.PI;
    const [outer, inner, gap] = [47.5, 35.5, 3.4];
    const [a1, b1] = [a + gap / outer, Math.max(a + gap / outer, b - gap / outer)];
    const [a2, b2] = [a + gap / inner, Math.max(a + gap / inner, b - gap / inner)];
    const big = (x: number, y: number) => (y - x > Math.PI ? 1 : 0);
    return `M${at(outer, a1)}A${outer} ${outer} 0 ${big(a1, b1)} 1 ${at(outer, b1)}L${at(inner, b2)}A${inner} ${inner} 0 ${big(a2, b2)} 0 ${at(inner, a2)}Z`;
  };
  return (
    <svg viewBox="0 0 100 100" className="size-26 shrink-0" aria-hidden>
      {parts.length < 2 ? (
        <circle cx="50" cy="50" r="41.5" fill="none" strokeWidth="17" stroke={parts[0]?.color ?? "var(--border)"} />
      ) : (
        parts.map((p, i) => <path key={p.color} d={slice(i)} fill={p.color} stroke={p.color} strokeWidth="5" strokeLinejoin="round" />)
      )}
    </svg>
  );
}

type ItemStat = { id: string; name: string; doses: number; low: boolean; label: string; used: number; change: number | null; received: number; wasted: number; rate: number };

const Dot = ({ color }: { color: string }) => <span className="mr-1.5 inline-block size-2 rounded-full" style={{ background: color }} aria-hidden />;

/**
 * one item on its own: stock, then what was used, received and wasted in the month.
 * Items are never added together: a BCG dose and a measles dose (or a syringe) are not the same thing.
 */
function ItemCard({ s, selected, onSelect }: { s: ItemStat; selected: boolean; onSelect: () => void }) {
  const { t } = useT();
  const warn = s.doses === 0 ? t("dash.cover.out") : s.low ? t("dash.cover.low") : null;
  return (
    <button type="button" aria-pressed={selected} data-low={s.low || s.doses === 0} title={warn ?? undefined} onClick={onSelect} className="item-card">
      <span className="truncate text-[17px] font-[650]">
        {s.name}
        {warn && <span className="sr-only">, {warn}</span>}
      </span>
      <span className="flex min-w-0 items-center gap-3.5">
        <StockRing onHand={s.doses} used={s.used} wasted={s.wasted} />
        <span className="min-w-0">
          <span className={cn("block text-[31px] leading-[1.05] font-[650] tracking-[-0.035em] tabular", s.doses === 0 && "text-destructive")}>{num(s.doses)}</span>
          <span className="mt-1 block text-[13px] text-muted-foreground"><Dot color={COLOR.onHand} />{s.label}</span>
        </span>
      </span>
      <span className="grid grid-cols-[1.35fr_1fr_1fr] gap-2 border-t pt-3.5">
        <span className="min-w-0">
          <span className="block truncate text-xs text-muted-foreground"><Dot color={COLOR.used} />{t("metric.used")}</span>
          <span className="text-[15px] font-[650] tabular">{num(s.used)}</span>
          {s.change !== null && Math.abs(s.change) >= 0.05 && (
            <span className={cn("ml-1 text-xs font-semibold whitespace-nowrap tabular", s.change > 0 ? "text-success" : "text-destructive")}>
              {s.change > 0 ? "+" : ""}{s.change.toFixed(1)}%
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-xs text-muted-foreground">{t("metric.received")}</span>
          <span className="text-[15px] font-[650] tabular">{num(s.received)}</span>
        </span>
        <span className="min-w-0">
          <span className="block truncate text-xs text-muted-foreground"><Dot color={COLOR.wasted} />{t("metric.wasted")}</span>
          <span className="text-[15px] font-[650] tabular">{num(s.wasted)}</span>
          {s.wasted > 0 && <span className="ml-1 text-xs text-muted-foreground tabular">{s.rate.toFixed(1)}%</span>}
        </span>
      </span>
    </button>
  );
}

export function DashSummary({ root, stores, range }: { root: Location; stores: string[]; range: Span }) {
  const { t } = useT();
  const set = new Set(stores);
  const past = range.to < TODAY;
  const prev = monthBefore(range);
  const month = monthLong(range.from.slice(0, 7));
  // every figure is for one item: different items are never added together
  const itemFlow = (itemId: string, metric: Metric, span: Span) => flowTotal({ stores: set, rootId: root.id, metric, itemId, span });

  // ---------- the cards: every antigen (an empty one matters), plus any other item that has stock ----------
  const stockOf = new Map(items.map((it) => [it.id, onHandAt(set, it.id, range.to)]));
  const shownItem = (it: Item) => it.type === "ANTIGEN" || (stockOf.get(it.id) ?? 0) > 0;
  // each antigen followed by its own diluent and accessories, then anything left over
  const byAntigen = antigens.flatMap((a) => [a, ...items.filter((it) => it.parentId === a.id)]);
  const tracked: Item[] = [...byAntigen, ...items.filter((it) => !byAntigen.includes(it))].filter(shownItem);

  // ---------- low = under a month of stock at the average use of the last 3 months ----------
  // a young system has less history: average over the days that have data, never over empty ones
  const firstDay = flows.reduce((m, f) => (set.has(f.locId) && f.day < m ? f.day : m), range.to);
  const back90 = addDays(range.to, -89);
  const useSpan: Span = { from: firstDay > back90 ? firstDay : back90, to: range.to };
  const perMonth = (id: string) => (itemFlow(id, "used", useSpan) / daysIn(useSpan)) * 30;

  const stats: ItemStat[] = tracked.map((it) => {
    const doses = stockOf.get(it.id) ?? 0;
    const used = itemFlow(it.id, "used", range);
    const wasted = itemFlow(it.id, "wasted", range);
    return {
      id: it.id,
      name: it.name,
      doses,
      low: doses < perMonth(it.id),
      label: past ? t("dash.atMonthEnd") : it.baseUnit === "dose" ? t("kpi.onHand") : t("dash.onHandUnits", { unit: t("unit.pcs") }),
      used,
      change: delta(used, itemFlow(it.id, "used", prev)),
      received: itemFlow(it.id, "received", range),
      wasted,
      rate: wasted + used > 0 ? (wasted / (wasted + used)) * 100 : 0,
    };
  });

  // ---------- the item the chart shows: picked, else the busiest of the month ----------
  const [picked, setPicked] = useState<string | null>(null);
  const busiest = [...stats].sort((x, y) => y.used - x.used || y.received - x.received)[0]?.id;
  const focus = tracked.find((it) => it.id === picked) ?? tracked.find((it) => it.id === busiest);

  return (
    <>
      <section aria-labelledby="dash-by-antigen" className="space-y-3">
        <h2 id="dash-by-antigen" className="pl-2 text-[17px] font-[650] text-white">{t("dash.byAntigen")}</h2>
        <Swap on={range.from} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-4">
          {stats.map((s) => (
            <ItemCard key={s.id} s={s} selected={s.id === focus?.id} onSelect={() => setPicked(s.id)} />
          ))}
        </Swap>
      </section>
      {focus && <RankCard root={root} stores={stores} range={range} month={month} item={focus} items={tracked} onItem={setPicked} />}
    </>
  );
}

type Kind = "bar" | "line" | "area" | "pie";
const kinds: { k: Kind; icon: IconType }[] = [
  { k: "bar", icon: ChartColumn },
  { k: "line", icon: ChartLine },
  { k: "area", icon: ChartArea },
  { k: "pie", icon: ChartPie },
];
const metrics: RankMetric[] = ["used", "received", "wasted"];

/** a round top for the scale, in four equal whole steps */
function scaleTop(max: number) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(max, 1) / 4)));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * p).find((x) => x * 4 >= max && x >= 1 && Number.isInteger(x));
  return (step ?? Math.max(1, 10 * p)) * 4;
}

type Row = { id: string; name: string; qty: number };

/**
 * which place used, received or wasted the most of one item in the month, most first; a DCC includes its health facilities.
 * A facility has no places under it, so it sees its own month week by week instead.
 */
function RankCard({ root, stores, range, month, item, items: list, onItem }: { root: Location; stores: string[]; range: Span; month: string; item: Item; items: Item[]; onItem: (id: string) => void }) {
  const { t, lang } = useT();
  const [metric, setMetric] = useState<RankMetric>("used");
  const [kind, setKind] = useState<Kind>("bar");
  const single = stores.length === 1;

  const weeks = (): Row[] =>
    [1, 8, 15, 22, 29].flatMap((d) => {
      const from = addDays(range.from, d - 1);
      if (from > range.to) return [];
      const end = d === 29 ? range.to : addDays(from, 6);
      const to = end > range.to ? range.to : end;
      const days = from === to ? String(d) : `${d}–${Number(to.slice(8, 10))}`;
      return [{ id: from, name: `${days} ${month.split(" ")[0]}`, qty: flowTotal({ stores: new Set(stores), rootId: root.id, metric, itemId: item.id, span: { from, to } }) }];
    });
  const rows: Row[] = single ? weeks() : rankPlaces({ root, stores, metric, itemId: item.id, span: range }).map((p) => ({ ...p, name: p.own ? t("dash.ownStore", { name: p.name }) : p.name }));
  const total = rows.reduce((s, r) => s + r.qty, 0);
  const unit = item.baseUnit === "dose" ? t("dash.doses") : t("unit.pcs");
  const rank = (i: number) => (lang === "so" ? `${i + 1}aad` : `${i + 1}${["th", "st", "nd", "rd"][(i + 1) % 100 > 10 && (i + 1) % 100 < 14 ? 0 : (i + 1) % 10] ?? "th"}`);
  const title = total === 0 ? t(`dash.none.${metric}`, { item: item.name, month }) : single ? t(`dash.own.${metric}`, { item: item.name }) : t(`dash.top.${metric}`, { place: rows[0].name, item: item.name });

  return (
    <section
      aria-label={title}
      className="grid min-w-0 gap-[18px] rounded-[22px] border border-rim bg-card p-4 shadow-card sm:p-6"
      style={{ "--mark": COLOR[metric] } as CSSProperties}
    >
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3">
        <div className="min-w-0 flex-[1_1_20rem]" aria-live="polite">
          <h3 className="text-xl leading-tight font-[650] tracking-[-0.025em] text-pretty sm:text-[22px]">{title}</h3>
          {total > 0 && <p className="mt-1 text-[15px] text-muted-foreground tabular">{t(`dash.sum.${metric}`, { n: num(single ? total : rows[0].qty), unit, month })}</p>}
        </div>
        <Select value={item.id} onValueChange={onItem}>
          <SelectTrigger className="min-w-0 flex-[1_1_8rem] font-semibold sm:w-44 sm:flex-none" aria-label={t("dash.pickAntigen")}><SelectValue /></SelectTrigger>
          <SelectContent align="end">
            {list.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
          <SelectTrigger className="min-w-0 flex-[1_1_8rem] font-semibold sm:w-36 sm:flex-none" aria-label={t("dash.chartType")}><SelectValue /></SelectTrigger>
          <SelectContent align="end">
            {kinds.map(({ k, icon: Icon }) => <SelectItem key={k} value={k}><Icon aria-hidden />{t(`dash.chart.${k}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Segmented value={metric} onChange={setMetric} label={t("dash.show")} options={metrics.map((m) => ({ id: m, label: t(`metric.${m}`) }))} />
      </div>

      {/* bars grow or shrink to their new height; every other change of chart fades */}
      <Swap on={total === 0 ? "none" : kind === "bar" ? "bar" : `${kind}${range.from}${metric}${item.id}`}>
      {total === 0 ? (
        <div className="grid h-64 place-items-center rounded-[18px] bg-muted/60 px-6 text-center">
          <span className="grid justify-items-center gap-3 text-sm text-muted-foreground">
            <ChartColumn className="size-8 opacity-60" aria-hidden />
            {title}
          </span>
        </div>
      ) : kind === "pie" ? (
        <PieChart rows={rows} total={total} rank={single ? undefined : rank} />
      ) : (
        <Columns rows={rows} kind={kind} rank={single ? undefined : rank} label={title} />
      )}
      </Swap>
    </section>
  );
}

function Rank({ i, text }: { i: number; text: string }) {
  return (
    <span className={cn("grid h-7 min-w-[46px] shrink-0 place-items-center rounded-full px-2.5 text-[13px] font-[650]", i === 0 ? "bg-primary text-primary-foreground" : "bg-muted")}>{text}</span>
  );
}

/** one column per place with its doses on top, then its rank and name; scrolls sideways when there are many */
function Columns({ rows, kind, rank, label }: { rows: Row[]; kind: Exclude<Kind, "pie">; rank?: (i: number) => string; label: string }) {
  const max = scaleTop(Math.max(...rows.map((r) => r.qty)));
  const y = (v: number) => (v / max) * 100;
  const line = rows.map((r, i) => `${i ? "L" : "M"}${i * 100 + 50} ${(280 - y(r.qty) * 2.8).toFixed(1)}`).join("");
  return (
    <div className="overflow-x-auto rounded-[18px] [scrollbar-width:thin] focus-visible:ring-[3px] focus-visible:ring-ring/60 focus-visible:outline-none" tabIndex={0} role="group" aria-label={label}>
      <div className="rank-plot" style={{ minWidth: rows.length * 96 + 52 }}>
        <div className="rank-axis tabular" aria-hidden>
          {[4, 3, 2, 1, 0].map((i) => <span key={i}>{num((max / 4) * i)}</span>)}
        </div>
        <div className="relative">
          {kind !== "bar" && (
            <svg viewBox={`0 0 ${rows.length * 100} 280`} preserveAspectRatio="none" className="absolute top-7 left-0 h-[280px] w-full overflow-visible" aria-hidden>
              {kind === "area" && <path d={`${line}L${rows.length * 100 - 50} 280L50 280Z`} fill="var(--mark)" fillOpacity={0.2} />}
              <path d={line} fill="none" stroke="var(--mark)" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          <ol className="rank-cols">
            {rows.map((r, i) => (
              <li key={r.id} className="grid min-w-0 content-start justify-items-center px-1.5 text-center">
                <span className="relative mb-3 flex h-[280px] w-full items-end justify-center">
                  {kind === "bar" ? (
                    <span className="rank-bar" style={{ height: `${y(r.qty)}%` }}><span className="rank-value tabular">{num(r.qty)}</span></span>
                  ) : (
                    <span className="rank-dot" style={{ bottom: `${y(r.qty)}%` }}><span className="rank-value tabular">{num(r.qty)}</span></span>
                  )}
                </span>
                {rank && <Rank i={i} text={rank(i)} />}
                <span className="mt-2 min-h-9 max-w-full text-sm leading-tight font-[650] break-words">{r.name}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

/** shares as a ring, with the same rows as a list beside it */
function PieChart({ rows, total, rank }: { rows: Row[]; total: number; rank?: (i: number) => string }) {
  // one hue, strongest first; the list beside it carries the names and numbers
  const shade = (i: number) => `color-mix(in srgb, var(--mark) ${Math.max(22, 100 - i * 10)}%, var(--card))`;
  const share = rows.map((r) => (r.qty / total) * 100);
  const start = (i: number) => share.slice(0, i).reduce((s, v) => s + v, 0);
  return (
    <div className="grid items-center gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:gap-8">
      <svg viewBox="0 0 300 300" className="w-full max-w-[300px] justify-self-center md:max-w-[380px]" aria-hidden>
        {rows.map((r, i) => {
          const mid = ((start(i) + share[i] / 2) / 50) * Math.PI - Math.PI / 2;
          return (
            <g key={r.id}>
              <circle cx="150" cy="150" r="98" fill="none" stroke={shade(i)} strokeWidth="52" pathLength={100} strokeDasharray={`${Math.max(0.2, share[i] - (rows.length > 1 ? 0.7 : 0))} 100`} strokeDashoffset={-start(i)} transform="rotate(-90 150 150)" />
              {rank && share[i] >= 3 && <text x={150 + 138 * Math.cos(mid)} y={155 + 138 * Math.sin(mid)} textAnchor="middle" fontSize="14" fontWeight="650" fill="var(--muted-foreground)">{i + 1}</text>}
            </g>
          );
        })}
      </svg>
      <ol className="max-h-[400px] divide-y overflow-y-auto pr-1 [scrollbar-width:thin]">
        {rows.map((r, i) => (
          <li key={r.id} className="flex min-h-[46px] items-center gap-3">
            {rank && <Rank i={i} text={rank(i)} />}
            <span className="size-3.5 shrink-0 rounded-[5px]" style={{ background: shade(i) }} aria-hidden />
            <span className="min-w-0 flex-1 text-[15px] font-semibold">{r.name}</span>
            <span className="text-[17px] font-[650] tracking-tight tabular">{num(r.qty)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** pill switch between a few choices */
function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; label: string }) {
  return (
    <div className="relative flex w-full gap-0.5 rounded-full bg-muted p-1 shadow-[inset_0_1px_3px_rgba(15,28,56,.14)] sm:w-auto" role="group" aria-label={label}>
      <SlidePill className="bg-card shadow-[0_3px_10px_-3px_rgba(15,28,56,.35)] dark:bg-[#2b4475]" />
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "relative h-9 flex-1 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/60",
            value === o.id && "text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
