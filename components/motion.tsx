"use client";
// Motion that answers the user: nothing here runs when a page first opens.
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const ACTIVE = ':scope > [data-state="active"], :scope > [aria-selected="true"], :scope > [aria-pressed="true"]';

/**
 * The highlight behind the chosen option; it slides to the next one. Put it first inside a `relative` list whose
 * options are `relative` too. It reads the chosen option from the DOM, so it works for Radix tabs and plain buttons.
 */
export function SlidePill({ className }: { className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const pill = ref.current;
    const list = pill?.parentElement;
    if (!pill || !list) return;
    const place = (slide: boolean) => {
      const on = list.querySelector<HTMLElement>(ACTIVE);
      pill.style.transitionDuration = slide ? "" : "0s";
      pill.style.opacity = on ? "1" : "0";
      if (!on) return;
      pill.style.width = `${on.offsetWidth}px`;
      pill.style.height = `${on.offsetHeight}px`;
      pill.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    };
    place(false);
    // slides for a new choice; jumps when only the size changed (window, language, a count)
    let last = list.querySelector(ACTIVE);
    const choice = new MutationObserver(() => {
      const now = list.querySelector(ACTIVE);
      if (now === last) return;
      last = now;
      place(true);
    });
    choice.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-state", "aria-selected", "aria-pressed"] });
    let first = true;
    const size = new ResizeObserver(() => {
      if (first) first = false;
      else place(false);
    });
    size.observe(list);
    for (const el of list.children) if (el !== pill) size.observe(el);
    return () => {
      choice.disconnect();
      size.disconnect();
    };
  }, []);
  return <span ref={ref} aria-hidden className={cn("slide-pill", className)} />;
}

/** Fades its content in when `on` changes, without remounting it: open rows and typed text stay. */
export function Swap({ on, className, children }: { on: string | number; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(on);
  useLayoutEffect(() => {
    if (seen.current === on) return;
    seen.current = on;
    const fade = ref.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    return () => fade?.cancel();
  }, [on]);
  return <div ref={ref} className={cn("min-w-0", className)}>{children}</div>;
}
