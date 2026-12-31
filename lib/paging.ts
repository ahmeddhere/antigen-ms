// The server returns at most 1000 rows a call (max_rows in supabase/config.jsonc) and does not say when it cut
// the rest off. Anything that can grow past that is read here, page by page.

export type Result = PromiseLike<{ data: unknown; error: { message: string } | null }>;
export type Row = Record<string, unknown>;

export const PAGE = 1000;
/** pages asked for at the same time once the first one came back full */
const AT_ONCE = 4;

export async function rows<T = Row>(q: Result): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw error instanceof Error ? error : Object.assign(new Error(error.message), error);
  return (data ?? []) as T[];
}

/** every row of a query. The query must have a fixed order that ends in a unique column, or pages can overlap. */
export async function allRows<T = Row>(page: (from: number, to: number) => Result): Promise<T[]> {
  const get = (n: number) => rows<T>(page(n * PAGE, n * PAGE + PAGE - 1));
  const out = await get(0);
  if (out.length < PAGE) return out;
  for (let n = 1; ; n += AT_ONCE) {
    const got = await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => get(n + i)));
    for (const g of got) for (const r of g) out.push(r);
    if (got.some((g) => g.length < PAGE)) return out;
  }
}
