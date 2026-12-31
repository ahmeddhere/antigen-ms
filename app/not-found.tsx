"use client";
import Link from "next/link";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { PageMessage } from "@/components/page-message";

export default function NotFound() {
  const { t } = useT();
  return (
    <PageMessage
      full
      title={t("page.missingTitle")}
      body={t("page.missingBody")}
      action={
        <Button asChild>
          <Link href="/">{t("page.home")}</Link>
        </Button>
      }
    />
  );
}
