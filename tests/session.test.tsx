// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionProvider, useSession } from "@/lib/session";
import { TODAY } from "@/lib/model";
import { fakeDb, seed } from "./fake-db";

const h = vi.hoisted(() => ({ sb: null as unknown }));
vi.mock("@/lib/supabase/client", () => ({ supabaseBrowser: () => h.sb }));
afterEach(cleanup);

it("opening the app loads the data once and is never ready without its user", async () => {
  const db = fakeDb(seed(TODAY));
  let fire: (event: string, s: unknown) => void = () => {};
  const session = { user: { id: "u1" } };
  const channel = { on: () => channel, subscribe: () => channel };
  const from = (t: string) => {
    const q = db.sb.from(t) as unknown as Record<string, unknown>;
    q.maybeSingle = async () => ({ data: db.tables[t][0], error: null });
    return q;
  };
  h.sb = {
    from,
    channel: () => channel,
    removeChannel: async () => {},
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: (cb: typeof fire) => ((fire = cb), { data: { subscription: { unsubscribe() {} } } }),
    },
  };
  const states: string[] = [];
  const Probe = () => {
    const { ready, user } = useSession();
    states.push(`${ready}:${user?.name ?? "none"}`);
    return <p>{user?.name}</p>;
  };
  render(<SessionProvider><Probe /></SessionProvider>);
  // the same person again, before and after the first load
  act(() => fire("SIGNED_IN", session));
  await screen.findByText("Test Person");
  await act(async () => fire("SIGNED_IN", session));
  expect(db.calls.filter((c) => c.table === "stock_ledger")).toHaveLength(1);
  expect(states).not.toContain("true:none");
});
