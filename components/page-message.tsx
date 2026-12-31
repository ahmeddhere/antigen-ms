"use client";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { EmptyState } from "./common";

/** A page with only a short message. `full` brings its own sky, for pages outside the app shell. */
export function PageMessage({ title, body, action, full }: { title: string; body: string; action: ReactNode; full?: boolean }) {
  const card = (
    <Card className="w-full max-w-md">
      <h1 className="sr-only">{title}</h1>
      <EmptyState title={title} description={body} action={action} />
    </Card>
  );
  if (!full) return <div className="grid place-items-center pt-6">{card}</div>;
  return (
    <main className="relative isolate grid min-h-dvh place-items-center overflow-clip bg-sea p-4">
      <div className="aurora" aria-hidden />
      {card}
    </main>
  );
}
