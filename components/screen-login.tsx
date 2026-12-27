"use client";
import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2 } from "@/components/icons";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TODAY } from "@/lib/model";
import { Mark } from "./app-shell";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LoginScreen() {
  const { t } = useT();
  const { ready, user, signInEmail } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<{ field: "email" | "password"; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // full page loads after an auth change: a soft route change could reuse the router cache
  // from the signed-out state and leave the spinner running until a manual refresh
  useEffect(() => {
    if (ready && user) window.location.replace("/");
  }, [ready, user]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const addr = email.trim().toLowerCase();
    if (!EMAIL_RE.test(addr)) return setError({ field: "email", msg: t("auth.emailError") });
    if (password.length < 6) return setError({ field: "password", msg: t("auth.passwordError") });
    setError(null);
    setBusy(true);
    const err = await signInEmail(addr, password);
    if (!err) return window.location.replace("/");
    setBusy(false);
    if (err === "INVALID_CREDENTIALS") setError({ field: "password", msg: t("auth.wrongPassword") });
    else if (err === "NETWORK") setError({ field: "password", msg: t("auth.network") });
    else if (err === "TOO_MANY") setError({ field: "password", msg: t("auth.tooMany") });
    else if (err === "INACTIVE") setError({ field: "email", msg: t("auth.inactive") });
    else setError({ field: "email", msg: t("auth.noUser") });
  }

  return (
    <div className="relative isolate flex min-h-dvh items-stretch justify-center gap-10 overflow-clip bg-sea p-4 sm:p-10">
      <div className="aurora h-full! [mask-image:none]!" aria-hidden />
      <BrandPanel />
      <div className="flex w-full max-w-[500px] flex-col self-center rounded-[34px] bg-card px-5 py-8 shadow-raised sm:px-11 sm:py-12">
      <main className="w-full">
        <div className="mb-8 flex flex-col">
          <Mark className="mb-5 size-11 lg:hidden" />
          <h1 className="text-[32px] leading-tight font-[650] tracking-[-0.03em]">{t("auth.title")}</h1>
          <p className="mt-2 text-[15px] text-muted-foreground">{t("auth.sub")}</p>
        </div>

        <form onSubmit={submit} className="grid gap-5" noValidate>
          <div className="grid gap-2">
            <Label htmlFor="email">{t("auth.email")}</Label>
            <Input
              id="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error?.field === "email" || undefined}
              aria-describedby={error?.field === "email" ? "email-err" : undefined}
              className="h-[50px] md:text-base"
            />
            {error?.field === "email" && <p id="email-err" className="text-sm text-destructive">{error.msg}</p>}
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">{t("auth.password")}</Label>
              <span className="text-xs text-muted-foreground">{t("auth.forgotShort")}</span>
            </div>
            <div className="relative">
              <Input
                id="password"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error?.field === "password" || undefined}
                aria-describedby={error?.field === "password" ? "password-err" : undefined}
                className="h-[50px] pr-12 md:text-base"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? t("auth.hide") : t("auth.show")}
              >
                {show ? <EyeOff /> : <Eye />}
              </Button>
            </div>
            {error?.field === "password" && <p id="password-err" className="text-sm text-destructive">{error.msg}</p>}
          </div>

          <Button type="submit" size="lg" disabled={busy} className="mt-1 h-13 text-base">
            {busy && <Loader2 className="animate-spin" />}
            {t("auth.signIn")}
          </Button>
        </form>
      </main>

      <footer className="mt-8 text-center text-xs text-muted-foreground">
        © {TODAY.slice(0, 4)} {t("auth.rights")}
      </footer>
      </div>
    </div>
  );
}

/** left side on wide screens: the brand on the navy sky, no data */
function BrandPanel() {
  const { t } = useT();
  return (
    <aside className="hidden min-w-0 flex-1 flex-col justify-between gap-4 p-3 text-white lg:flex">
      <div className="flex items-center gap-3 text-[17px] font-bold">
        <Mark className="size-11" />
        Banadir EPI
      </div>
      <div className="flex flex-1 items-center justify-center py-5">
        <GlassMark className="h-auto w-full max-w-[560px]" />
      </div>
      <p className="text-[44px] leading-[1.05] font-[650] tracking-[-0.03em] text-balance">{t("app.tagline")}</p>
    </aside>
  );
}

/** the app's mark, large and in glass, in front of a warm and a cool light */
function GlassMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 560 470" className={className} aria-hidden>
      <defs>
        <linearGradient id="lg-glass" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".62" />
          <stop offset=".45" stopColor="#fff" stopOpacity=".12" />
          <stop offset="1" stopColor="#fff" stopOpacity=".34" />
        </linearGradient>
        <linearGradient id="lg-cool" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9db8f0" />
          <stop offset="1" stopColor="#3f639f" />
        </linearGradient>
        <linearGradient id="lg-warm" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffbf85" />
          <stop offset="1" stopColor="#d9702a" />
        </linearGradient>
      </defs>
      <circle cx="410" cy="130" r="92" fill="url(#lg-warm)" />
      <circle cx="150" cy="352" r="70" fill="url(#lg-cool)" />
      <circle cx="270" cy="235" r="190" fill="#1c3158" fillOpacity=".62" />
      <circle cx="270" cy="235" r="168" fill="none" stroke="url(#lg-glass)" strokeWidth="44" />
      <circle cx="270" cy="235" r="190" fill="none" stroke="#fff" strokeOpacity=".6" strokeWidth="1.5" />
      <rect x="190" y="155" width="160" height="160" rx="26" fill="url(#lg-glass)" />
      <rect x="190.8" y="155.8" width="158.4" height="158.4" rx="25" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.5" />
    </svg>
  );
}
