"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import {
  ChevronLeft, Languages, LogOut, Monitor, Moon, Sun,
} from "@/components/icons";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { navFor, type NavItem } from "@/lib/nav";
import { requestsToApprove } from "@/lib/data";
import { locById, roleLabel } from "@/lib/model";
import { cn } from "@/lib/utils";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { NotificationBell } from "@/components/notifications";

export function Mark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "peach grid shrink-0 place-items-center rounded-[11px]",
        className,
      )}
      aria-hidden
    >
      <svg viewBox="0 0 16 16" className="size-[55%]">
        <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <rect x="5" y="5" width="6" height="6" rx="1" fill="currentColor" />
      </svg>
    </span>
  );
}

const initials = (n: string) => n.split(" ").map((p) => p[0]).join("").slice(0, 2);
const isActive = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"));

function useNavCounts() {
  const { location } = useSession();
  if (!location) return {} as Record<string, number>;
  return {
    "/transfers": requestsToApprove(location.id).length,
  } as Record<string, number>;
}

function PlaceSwitcher() {
  const { user, location } = useSession();
  const { t } = useT();
  if (!user || !location) return null;
  // the place is fixed by the administrator, nothing to switch
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" className="pointer-events-none">
          <Mark className="size-8" />
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-[15px] font-bold tracking-tight text-sidebar-accent-foreground">{location.name}</span>
            <span className="truncate text-xs font-medium text-sidebar-foreground">{roleLabel(t, user.role, location)}</span>
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** avatar in the top bar: who is signed in, language and theme */
function UserMenu() {
  const { user } = useSession();
  const { t, lang, setLang } = useT();
  const { theme, setTheme } = useTheme();
  if (!user) return null;
  return (
    // non-modal: a modal menu locks page scroll and hides the scrollbar, which shifts the whole page sideways
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full" aria-label={user.name} title={user.name}>
          <Avatar className="size-10">
            <AvatarFallback className="peach text-sm font-bold text-sidebar-primary-foreground">{initials(user.name)}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60" side="bottom" align="end" sideOffset={8}>
        <DropdownMenuLabel className="flex items-center gap-2 font-normal">
          <Avatar className="size-8">
            <AvatarFallback className="peach text-xs font-bold text-sidebar-primary-foreground">{initials(user.name)}</AvatarFallback>
          </Avatar>
          <div className="grid min-w-0 flex-1 leading-tight">
            <span className="truncate text-sm font-semibold text-foreground">{user.name}</span>
            <span className="truncate text-xs text-muted-foreground">{user.email}</span>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages /> {t("menu.language")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={lang} onValueChange={(v) => setLang(v as "en" | "so")}>
                <DropdownMenuRadioItem value="en">English</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="so">Soomaali</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Sun /> {t("menu.theme")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
                <DropdownMenuRadioItem value="light"><Sun /> {t("menu.light")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark"><Moon /> {t("menu.dark")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="system"><Monitor /> {t("menu.system")}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** sidebar footer: sign out */
function SignOutButton() {
  const { signOut } = useSession();
  const { t } = useT();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={t("auth.signOut")}
          className="gap-2.5 px-1"
          onClick={async () => {
            await signOut();
            // full page load: drops the router cache and the last user's data held in memory
            window.location.replace("/login");
          }}
        >
          <span className="nav-tile"><LogOut /></span>
          <span>{t("auth.signOut")}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function NavGroup({ label, items: list, counts }: { label?: string; items: NavItem[]; counts: Record<string, number> }) {
  const path = usePathname();
  const { t } = useT();
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu>
        {list.map((n) => {
          const Icon = n.icon;
          return (
            <SidebarMenuItem key={n.href}>
              <SidebarMenuButton asChild className="gap-2.5 px-1" isActive={isActive(path, n.href)} tooltip={t(n.key)}>
                <Link href={n.href} onClick={() => setOpenMobile(false)}>
                  <span className="nav-tile"><Icon /></span>
                  <span>{t(n.key)}</span>
                </Link>
              </SidebarMenuButton>
              {!!counts[n.href] && <SidebarMenuBadge className="top-2.5! right-2 rounded-full bg-gold px-1.5 text-[11px] font-bold text-gold-foreground! tabular">{counts[n.href]}</SidebarMenuBadge>}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function AppSidebar() {
  const { user } = useSession();
  const { t } = useT();
  const counts = useNavCounts();
  if (!user) return null;
  const nav = navFor(user.role);
  return (
    <Sidebar collapsible="icon" variant="floating">
      <EdgeToggle />
      <SidebarHeader className="px-2 pt-4 pb-2">
        <PlaceSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <NavGroup label={t("nav.workGroup")} items={nav.filter((n) => n.group === "main")} counts={counts} />
        {nav.some((n) => n.group === "admin") && <NavGroup label={t("nav.adminGroup")} items={nav.filter((n) => n.group === "admin")} counts={counts} />}
      </SidebarContent>
      <SidebarFooter className="mx-2 mb-1 border-t border-sidebar-border px-0 pt-3">
        <SignOutButton />
      </SidebarFooter>
    </Sidebar>
  );
}

/** three lines, shortest at the bottom: opens the menu on phones */
function MenuIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -2.25 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="size-[22px]" aria-hidden>
      <path d="M19 5 L3 5" />
      <path d="M14.5 9.5 L3 9.5" />
      <path d="M10.5 14.5 L3 14.5" />
    </svg>
  );
}

/** round arrow on the sidebar's right edge; shows on hover or keyboard focus, always on touch screens */
function EdgeToggle() {
  const { state, toggleSidebar, isMobile } = useSidebar();
  const { t } = useT();
  if (isMobile) return null;
  const open = state === "expanded";
  const label = t(open ? "menu.collapse" : "menu.expand");
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      aria-label={label}
      title={label}
      aria-expanded={open}
      className="absolute top-6 -right-3 z-30 grid size-6 place-items-center rounded-full border bg-card text-foreground shadow-card transition-[opacity,transform] duration-150 hover:scale-110 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
    >
      {/* one chevron that turns with the sidebar instead of swapping icons */}
      <ChevronLeft className="size-3.5 transition-transform duration-250 ease-(--ease-drawer) motion-reduce:transition-none data-[closed=true]:rotate-180" data-closed={!open} aria-hidden />
    </button>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const { t } = useT();
  const dark = resolvedTheme === "dark";
  return (
    <Button variant="ghost" size="icon" aria-label={t("menu.theme")} title={t("menu.theme")} onClick={() => setTheme(dark ? "light" : "dark")}>
      <Sun className="hidden dark:block" />
      <Moon className="dark:hidden" />
    </Button>
  );
}

const TITLES: Record<string, string> = {
  "/": "nav.dashboard",
  "/stock": "nav.stock",
  "/transfers": "nav.transfers",
  "/distribution": "nav.distribution",
  "/usage": "nav.usage",
  "/reports": "nav.reports",
  "/admin/locations": "nav.locations",
  "/admin/items": "nav.items",
  "/admin/users": "nav.users",
  "/admin/periods": "nav.periods",
  "/admin/audit": "nav.audit",
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const { ready, user, location, loadError } = useSession();
  const { t } = useT();
  const path = usePathname();
  // the first page opens still; pages after it fade in (see .swap-in)
  const [page, setPage] = useState({ path, moved: false });
  if (page.path !== path) setPage({ path, moved: true });

  // pages outside the role's menu (e.g. /admin for non-administrators) go back to the dashboard;
  // the database refuses their data and actions anyway
  const allowed = !user || navFor(user.role).some((n) => n.href === path);

  useEffect(() => {
    if (ready && !user) window.location.replace("/login");
    else if (ready && !allowed) window.location.replace("/");
  }, [ready, user, allowed]);

  if (!ready || !user || !location || !allowed) {
    // same sky as the loaded page, so opening the app does not flash from white to navy
    return (
      <div className="relative isolate min-h-dvh bg-sea">
        <div className="aurora" aria-hidden />
      </div>
    );
  }

  const parent = location.parentId ? locById(location.parentId).name : null;

  return (
    <SidebarProvider className="relative isolate bg-sea">
      <div className="aurora" aria-hidden />
      <AppSidebar />
      <SidebarInset className="min-w-0 overflow-clip">
        <header className="relative z-20 mx-auto w-full max-w-[96rem] shrink-0 px-3 pt-3 sm:px-4 lg:px-6">
          <div className="flex h-16 items-center gap-2 glass-bar rounded-full pr-3 pl-5 sm:pl-6 [&_[data-slot=button]]:text-white [&_[data-slot=button]]:hover:bg-white/12">
            {/* phones open the menu from here; on larger screens the arrow on the sidebar's edge does it */}
            <SidebarTrigger className="-ml-1 size-9 md:hidden" aria-label={t("menu.open")} title={t("menu.open")}>
              <MenuIcon />
            </SidebarTrigger>
            <Separator orientation="vertical" className="mr-1 bg-white/25 data-[orientation=vertical]:h-5 md:hidden" />
            <p className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">{t(TITLES[path] ?? "nav.dashboard")}</p>
            <NotificationBell />
            <ThemeToggle />
            <UserMenu />
          </div>
        </header>
        <div className="mx-auto w-full max-w-[96rem] flex-1 px-3 pt-5 pb-10 sm:px-4 lg:px-6">
          {parent && <p className="sr-only">{t("shell.under", { place: parent })}</p>}
          {loadError && (
            <p role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-card px-4 py-3 text-sm">
              {t("live.loadError")} <span className="font-mono text-xs text-muted-foreground">{loadError}</span>
            </p>
          )}
          {/* Fresh data from Supabase re-renders the screens through the session context (its version);
              they are not remounted, so open tabs, dialogs, filters and typed text survive a reload. */}
          <div key={path} data-moved={page.moved || undefined}>
            {/* the light page starts under the page's tabs or buttons; the dashboard places its own, lower down */}
            {path !== "/" && <div className="shore mt-28" aria-hidden />}
            {/* the dashboard marks its own parts, so its light page stays put */}
            <div className={path === "/" ? undefined : "swap-in"}>{children}</div>
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
