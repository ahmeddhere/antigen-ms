"use client";
import { useEffect } from "react";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { PageMessage } from "@/components/page-message";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useT();
  useEffect(() => {
    console.error(error);
  }, [error]);
  return <PageMessage full title={t("page.errorTitle")} body={t("page.errorBody")} action={<Button onClick={() => retry()}>{t("page.retry")}</Button>} />;
}
