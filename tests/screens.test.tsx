// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import DashboardScreen from "@/components/screen-dashboard";
import ErrorPage from "@/app/error";
import NotFound from "@/app/not-found";
import { TooltipProvider } from "@/components/ui/tooltip";
import { I18nProvider } from "@/lib/i18n";
import { loadLive } from "@/lib/live";
import { TODAY, locations } from "@/lib/model";
import { addDays } from "@/lib/range";
import { fakeDb, seed } from "./fake-db";

vi.mock("@/lib/session", () => ({
  useSession: () => ({
    ready: true, version: 1, loadError: null, can: () => true, reload: async () => {},
    user: { id: "u1", name: "Test Person", role: "REGION", locationId: "1", active: true },
    location: locations.find((l) => l.id === "1"),
    scope: ["1", "2"],
  }),
}));

const show = (ui: React.ReactNode) => render(<I18nProvider><TooltipProvider>{ui}</TooltipProvider></I18nProvider>);

beforeAll(async () => {
  const none = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("ResizeObserver", none);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.animate = (() => ({ cancel() {} })) as never;
  const t = seed(TODAY);
  t.batches[0].expiry = addDays(TODAY, 30);
  await loadLive(fakeDb(t).sb, { who: "u1", locationId: 1 });
});
afterEach(cleanup);

it("dashboard tabs open with the arrow keys", () => {
  show(<DashboardScreen />);
  const tabs = screen.getAllByRole("tab");
  expect(tabs.map((x) => x.tabIndex)).toEqual([0, -1, -1]);
  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[1].id);
  fireEvent.keyDown(tabs[1], { key: "Home" });
  fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
  expect(tabs[2].getAttribute("aria-selected")).toBe("true");
});

it("expiry tooltip gives the days left and never a VVM stage", async () => {
  show(<DashboardScreen />);
  fireEvent.click(screen.getAllByRole("tab")[1]);
  fireEvent.focus(screen.getByText("30 days left").closest("[data-slot=tooltip-trigger]")!);
  const tip = await screen.findByRole("tooltip");
  expect(tip.textContent).toContain("30 days left");
  expect(tip.textContent).not.toMatch(/stage/i);
});

it("error page offers another try, missing page a way home", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const retry = vi.fn();
  show(<ErrorPage error={new Error("x")} retry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();
  log.mockRestore();
  cleanup();
  show(<NotFound />);
  expect(screen.getByRole("link", { name: "Go to the dashboard" }).getAttribute("href")).toBe("/");
});
