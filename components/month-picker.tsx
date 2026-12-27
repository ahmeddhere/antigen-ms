"use client";
import { useState } from "react";
import { useT } from "@/lib/i18n";
import { monthLong, monthShort } from "@/lib/format";
import { CalendarMonth, ChevronDown, ChevronLeft, ChevronRight } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** Picks one month ("YYYY-MM") between `min` and `max`, from a small calendar of twelve months. */
export function MonthPicker({ value, min, max, onChange }: { value: string; min: string; max: string; onChange: (ym: string) => void }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(value.slice(0, 4)));
  const first = Number(min.slice(0, 4));
  const last = Number(max.slice(0, 4));
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setYear(Number(value.slice(0, 4)));
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" className="glass hover:bg-transparent hover:text-white hover:brightness-110" aria-label={`${t("dash.pickMonth")}: ${monthLong(value)}`}>
          <CalendarMonth className="size-5" />
          {monthLong(value)}
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3" aria-label={t("dash.pickMonth")}>
        <div className="mb-2 flex h-9 items-center justify-between pl-1.5">
          <p className="text-[15px] font-semibold tabular" aria-live="polite">{year}</p>
          {first < last && (
            <div className="flex gap-1">
              <Button variant="ghost" size="icon-sm" disabled={year <= first} onClick={() => setYear(year - 1)} aria-label={t("dash.prevYear")}><ChevronLeft /></Button>
              <Button variant="ghost" size="icon-sm" disabled={year >= last} onClick={() => setYear(year + 1)} aria-label={t("dash.nextYear")}><ChevronRight /></Button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1">
          {Array.from({ length: 12 }, (_, i) => {
            const ym = `${year}-${String(i + 1).padStart(2, "0")}`;
            const on = ym === value;
            return (
              <button
                key={ym}
                type="button"
                aria-pressed={on}
                aria-label={monthLong(ym)}
                disabled={ym < min || ym > max}
                onClick={() => {
                  onChange(ym);
                  setOpen(false);
                }}
                className={cn(
                  "h-11 rounded-[12px] text-sm font-semibold transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/60 disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-45",
                  on && "bg-primary text-primary-foreground hover:bg-primary",
                )}
              >
                {monthShort(ym)}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
