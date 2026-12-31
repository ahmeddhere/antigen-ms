// Figures the dashboard compares: per antigen, per month and per place, built from the loaded ledger (flows)
// and current balances. Everything is in doses.
import {
  antigens, balances, batchById, childrenOf, daysUntil, descendantsOf, facilitiesMissingUsage, flows, itemById, TODAY,
  type Flow, type Location,
} from "./model";

export type Metric = "used" | "received" | "wasted" | "onHand";
export type Span = { from: string; to: string };

/**
 * does this ledger row count for the metric?
 * received = stock that came in from outside the place: RECEIVED anywhere in it, or a transfer into the place's own store
 * (transfers between stores inside the place would otherwise count twice)
 */
export function counts(f: Flow, metric: Metric, rootId: string) {
  if (metric === "used") return f.movement === "USED";
  if (metric === "wasted") return f.movement === "OPEN_VIAL_WASTE" || f.movement === "WASTAGE";
  if (metric === "received") return f.movement === "RECEIVED" || ((f.movement === "TRANSFER_IN" || f.movement === "REDIST_IN") && f.locId === rootId);
  return false;
}

/** sum of a movement metric over stores, optionally for one item, within a span of days or a set of months */
export function flowTotal(o: { stores: Set<string>; rootId: string; metric: Metric; itemId?: string; span?: Span; months?: Set<string> }) {
  let s = 0;
  for (const f of flows) {
    if (!o.stores.has(f.locId) || (o.itemId && f.itemId !== o.itemId)) continue;
    if (o.span && (f.day < o.span.from || f.day > o.span.to)) continue;
    if (o.months && !o.months.has(f.period)) continue;
    if (counts(f, o.metric, o.rootId)) s += f.qty;
  }
  return s;
}

/** usable doses now (not expired) */
export function onHand(stores: Set<string>, itemId?: string) {
  let s = 0;
  for (const b of balances) {
    if (!stores.has(b.storeId) || b.doses <= 0) continue;
    const bt = batchById(b.batchId);
    if (itemId ? bt.itemId !== itemId : itemById(bt.itemId).type !== "ANTIGEN") continue;
    if (daysUntil(bt.expiry) <= 0) continue;
    s += b.doses;
  }
  return s;
}

/**
 * usable doses at the end of a past day: every lot still in date on that day, walked back through each movement since.
 * For today it is the same as onHand.
 */
export function onHandAt(stores: Set<string>, itemId: string, day: string) {
  if (day >= TODAY) return onHand(stores, itemId);
  let s = 0;
  for (const b of balances) {
    if (!stores.has(b.storeId)) continue;
    const bt = batchById(b.batchId);
    if (bt.itemId === itemId && bt.expiry > day) s += b.doses;
  }
  for (const f of flows) if (f.itemId === itemId && f.day > day && stores.has(f.locId)) s -= f.net;
  return Math.max(0, s);
}

/** the ids of the stores with none of an item at the end of a day */
export function storesWithout(stores: string[], itemId: string, day: string) {
  const left = new Map(stores.map((id) => [id, 0]));
  for (const b of balances) {
    const s = left.get(b.storeId);
    if (s === undefined) continue;
    const bt = batchById(b.batchId);
    if (bt.itemId === itemId && bt.expiry > day) left.set(b.storeId, s + b.doses);
  }
  if (day < TODAY)
    for (const f of flows) {
      const s = left.get(f.locId);
      if (s !== undefined && f.itemId === itemId && f.day > day) left.set(f.locId, s - f.net);
    }
  return stores.filter((id) => left.get(id)! <= 0);
}

export type ExpiryGroup = { expiry: string; doses: number; stores: string[]; urgent: boolean };

/**
 * what expires first for an item across the stores: lots already expired, then lots that expire within 60 days.
 * With neither, only the next expiry date.
 */
export function expiryGroups(stores: Set<string>, itemId: string): ExpiryGroup[] {
  const lots = balances
    .filter((b) => b.doses > 0 && stores.has(b.storeId) && batchById(b.batchId).itemId === itemId)
    .map((b) => ({ store: b.storeId, doses: b.doses, expiry: batchById(b.batchId).expiry }))
    .sort((x, y) => x.expiry.localeCompare(y.expiry));
  const group = (list: typeof lots, urgent: boolean): ExpiryGroup[] =>
    list.length ? [{ expiry: list[0].expiry, doses: list.reduce((s, l) => s + l.doses, 0), stores: [...new Set(list.map((l) => l.store))], urgent }] : [];
  const expired = lots.filter((l) => daysUntil(l.expiry) <= 0);
  const soon = lots.filter((l) => daysUntil(l.expiry) > 0 && daysUntil(l.expiry) <= 60);
  const urgent = [...group(expired, true), ...group(soon, true)];
  return urgent.length ? urgent : group(lots.filter((l) => l.expiry === lots[0].expiry), false);
}

/** the last day an item came into the stores, up to a day, and how much; the ledger goes back 12 months */
export function lastReceived(stores: Set<string>, itemId: string, day: string) {
  let last: { day: string; doses: number } | null = null;
  for (const f of flows) {
    if (f.itemId !== itemId || f.day > day || !stores.has(f.locId) || f.net <= 0 || !["RECEIVED", "TRANSFER_IN", "REDIST_IN"].includes(f.movement)) continue;
    if (!last || f.day > last.day) last = { day: f.day, doses: f.qty };
    else if (f.day === last.day) last.doses += f.qty;
  }
  return last;
}

export type RankMetric = Exclude<Metric, "onHand">;
/**
 * the places directly under the root by one item's doses in a span, most first. Each place counts itself and everything
 * under it: a DCC is its own store plus its health facilities. The root's own store is a row too (own), except for
 * "received", where it would be the total of everyone else. Places with none are left out.
 */
export function rankPlaces(o: { root: Location; stores: string[]; metric: RankMetric; itemId: string; span: Span }) {
  const scope = new Set(o.stores);
  // a closed place still counts, so the rows add up to the cards
  const kids = childrenOf(o.root.id).filter((c) => scope.has(c.id)).map((c) => ({ loc: c, own: false, stores: storesOf(c, scope) }));
  const own = o.metric === "received" ? [] : [{ loc: o.root, own: true, stores: new Set([o.root.id]) }];
  return [...own, ...kids]
    .map((p) => ({ id: p.loc.id, name: p.loc.name, own: p.own, qty: flowTotal({ stores: p.stores, rootId: p.loc.id, metric: o.metric, itemId: o.itemId, span: o.span }) }))
    .filter((p) => p.qty > 0)
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
}

/** a place and every store under it, limited to what the user can see */
export function storesOf(loc: Location, scope: Set<string>) {
  return new Set([loc.id, ...descendantsOf(loc.id).map((l) => l.id)].filter((id) => scope.has(id)));
}

/** rows to compare: the place's own store first, then each place directly under it */
export function placesUnder(root: Location, scope: Set<string>) {
  const own = { loc: root, own: true, stores: new Set([root.id]) };
  const kids = childrenOf(root.id)
    .filter((c) => c.active && scope.has(c.id))
    .map((c) => ({ loc: c, own: false, stores: storesOf(c, scope) }));
  return [own, ...kids];
}

export type PlaceRow = {
  loc: Location;
  /** the place's own store, not the places under it */
  own: boolean;
  /** one store only, nothing under it */
  single: boolean;
  /** last day with stock coming in from outside the place, and which antigens; null when the ledger has none */
  received: { day: string; items: string[] } | null;
  /** last day with doses used */
  used: string | null;
  /** facilities that have not entered usage today; always empty for a past month */
  missing: string[];
};

/** what a place did, up to the end of the span: last delivery, last usage, and who still has to enter today's usage */
export function placeRow(p: { loc: Location; own: boolean; stores: Set<string> }, span: Span): PlaceRow {
  const isAntigen = new Set(antigens.map((a) => a.id));
  let received: PlaceRow["received"] = null;
  let used: string | null = null;
  for (const f of flows) {
    if (!p.stores.has(f.locId) || !isAntigen.has(f.itemId) || f.day > span.to) continue;
    // deleted or fully corrected: nothing was left of it that day
    if (f.qty === 0) continue;
    if (counts(f, "used", p.loc.id)) {
      if (!used || f.day > used) used = f.day;
    } else if (counts(f, "received", p.loc.id)) {
      if (!received || f.day > received.day) received = { day: f.day, items: [f.itemId] };
      else if (f.day === received.day && !received.items.includes(f.itemId)) received.items.push(f.itemId);
    }
  }
  const missing = span.to < TODAY ? [] : facilitiesMissingUsage.filter((id) => p.stores.has(id));
  return { loc: p.loc, own: p.own, single: p.stores.size === 1, received, used, missing };
}
