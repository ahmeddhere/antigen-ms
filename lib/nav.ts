import type { Role } from "./model";
import {
  Boxes, CalendarMonth, ChartSquare, ClipboardList, JarOfPills, LayoutDashboard, Lock, MapPin, Syringe, Truck, Users, type IconType,
} from "@/components/icons";

export type NavItem = { href: string; key: string; icon: IconType; group: "main" | "admin" };

const ALL: NavItem[] = [
  { href: "/", key: "nav.dashboard", icon: LayoutDashboard, group: "main" },
  { href: "/stock", key: "nav.stock", icon: Boxes, group: "main" },
  { href: "/transfers", key: "nav.transfers", icon: Truck, group: "main" },
  // region store only (distribution.create); the shell sends anyone else back to the dashboard
  { href: "/distribution", key: "nav.distribution", icon: CalendarMonth, group: "main" },
  { href: "/usage", key: "nav.usage", icon: Syringe, group: "main" },
  { href: "/reports", key: "nav.reports", icon: ChartSquare, group: "main" },
  { href: "/admin/locations", key: "nav.locations", icon: MapPin, group: "admin" },
  { href: "/admin/items", key: "nav.items", icon: JarOfPills, group: "admin" },
  { href: "/admin/users", key: "nav.users", icon: Users, group: "admin" },
  { href: "/admin/periods", key: "nav.periods", icon: Lock, group: "admin" },
  { href: "/admin/audit", key: "nav.audit", icon: ClipboardList, group: "admin" },
];

const BY_ROLE: Record<Role, string[]> = {
  ADMIN: ALL.map((n) => n.href),
  REGION: ALL.map((n) => n.href),
  DCC: ["/", "/stock", "/transfers", "/usage", "/reports"],
  FACILITY: ["/", "/stock", "/transfers", "/usage", "/reports"],
};

export const navFor = (role: Role) => ALL.filter((n) => BY_ROLE[role].includes(n.href));
