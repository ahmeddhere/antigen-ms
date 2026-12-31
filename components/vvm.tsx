"use client";
import { NO_EXPIRY, daysUntil } from "@/lib/model";
import { date } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/**
 * Expiry indicator: a coloured dot that tracks shelf life. It knows only the expiry date, nothing about heat, so the
 * screen never calls it a stage: that word belongs to the vaccine vial monitor on the vial itself.
 * Level 1 green, 2 yellow-green (usable), 3 orange (use first), 4 red (discard).
 */
export function vvmStage(days: number) {
  if (days <= 0) return 4;
  if (days <= 60) return 3;
  if (days <= 180) return 2;
  return 1;
}

export function VVM({ expiry, className }: { expiry: string; className?: string }) {
  const { t } = useT();
  const days = daysUntil(expiry);
  if (expiry === NO_EXPIRY) return <span className={cn("text-sm text-muted-foreground", className)}>—</span>;
  const stage = vvmStage(days);
  const dot =
    stage === 4 ? "var(--destructive)" : stage === 3 ? "var(--warning)" : stage === 2 ? "color-mix(in oklch, var(--success) 55%, var(--warning))" : "var(--success)";
  const label = stage === 4 ? t("vvm.expired") : days <= 60 ? t("vvm.days", { n: days }) : date(expiry);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-flex cursor-default items-center gap-2", className)}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden className="shrink-0">
            <circle cx="5" cy="5" r="5" fill={dot} />
          </svg>
          <span
            className={cn(
              "text-sm whitespace-nowrap tabular",
              stage === 4 ? "font-medium text-destructive" : stage === 3 ? "font-medium text-warning" : "text-foreground",
            )}
          >
            {label}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {date(expiry)} · {days <= 0 ? t("vvm.expired") : t("vvm.days", { n: days })}
      </TooltipContent>
    </Tooltip>
  );
}
