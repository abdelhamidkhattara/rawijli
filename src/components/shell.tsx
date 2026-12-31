"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Bot,
  Briefcase,
  CalendarDays,
  ChevronDown,
  FileText,
  Gavel,
  LayoutDashboard,
  Link2,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
  Wallet,
} from "lucide-react";
import { Logo } from "./brand";
import { ThemeToggle } from "./theme";
import { Avatar, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/misc";
import { Button } from "./ui/button";
import { useAuth, homeFor } from "@/state/auth";
import { notifyService } from "@/services";
import { useDb } from "@/hooks/use-db";
import { LanguageSwitcher } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Role } from "@/shared/types/domain";

type NavItem = { to: string; label: string; icon: typeof Bot };

const ownerNav: NavItem[] = [
  { to: "/app", label: "Overview", icon: LayoutDashboard },
  { to: "/app/ads", label: "Ads manager", icon: Megaphone },
  { to: "/app/copilot", label: "Copilot studio", icon: Sparkles },
  { to: "/app/calendar", label: "Calendar", icon: CalendarDays },
  { to: "/app/connections", label: "Connections", icon: Link2 },
  { to: "/app/marketplace", label: "Marketplace", icon: Store },
  { to: "/app/jobs", label: "Job briefs", icon: Briefcase },
  { to: "/app/contracts", label: "Contracts", icon: Wallet },
  { to: "/app/team", label: "Access", icon: Users },
  { to: "/app/approvals", label: "Approvals", icon: ShieldCheck },
  { to: "/app/messages", label: "Messages", icon: MessageSquare },
  { to: "/app/settings", label: "Workspace settings", icon: Settings },
];

const proNav: NavItem[] = [
  { to: "/pro", label: "Desk", icon: LayoutDashboard },
  { to: "/pro/jobs", label: "Job board", icon: Briefcase },
  { to: "/pro/contracts", label: "Contracts", icon: Wallet },
  { to: "/pro/profile", label: "Profile", icon: Users },
  { to: "/pro/deliverables", label: "Deliverables", icon: FileText },
  { to: "/pro/messages", label: "Messages", icon: MessageSquare },
];

const adminNav: NavItem[] = [
  { to: "/admin", label: "Platform", icon: LayoutDashboard },
  { to: "/admin/users", label: "Users", icon: Users },
  { to: "/admin/vetting", label: "Vetting", icon: ShieldCheck },
  { to: "/admin/disputes", label: "Disputes", icon: Gavel },
];

function isNavActive(pathname: string, to: string) {
  if (to === "/app" || to === "/pro" || to === "/admin") return pathname === to;
  return pathname === to || pathname.startsWith(`${to}/`);
}

function ShellFrame({ role, children }: { role: Role; children: ReactNode }) {
  const { user, ready, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname() ?? homeFor(role);
  const db = useDb();
  const home = homeFor(role);
  const nav = role === "owner" ? ownerNav : role === "freelancer" ? proNav : adminNav;

  useEffect(() => {
    if (!ready) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    if (user.role !== role) router.replace(homeFor(user.role));
  }, [ready, user, role, router]);

  if (!ready || !user || user.role !== role) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <Logo markOnly className="h-10 w-10" />
          <p className="text-sm text-muted-foreground">Loading workspace.</p>
        </div>
      </div>
    );
  }

  const notes = db.notifications.filter((n) => n.userId === user.id && !n.read);
  const navTarget = (href: string | null | undefined) => {
    const raw = href || home;
    if (role === "owner" && raw === "/admin/disputes") return "/app/contracts";
    return raw;
  };

  const activeItem = nav.find((item) => isNavActive(pathname, item.to));
  const roleBadge = role === "owner" ? "Owner workspace" : role === "freelancer" ? "Freelancer desk" : "Admin console";
  const sectionLabel = role === "owner" ? "Workspace" : role === "freelancer" ? "Studio" : "Management";

  return (
    <div className="flex min-h-screen bg-background">
      {/* Midnight Navy signature sidebar (logical border-e keeps RTL placement natural) */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-e border-white/10 bg-navy text-white md:flex lg:w-64">
        <div className="px-4 pb-4 pt-5">
          <Link href={home} className="inline-flex rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange" aria-label="Rawijli home">
            <Logo light size="md" />
          </Link>
          <div className="mt-3.5 inline-flex items-center gap-2 rounded-full bg-white/[0.07] px-2.5 py-1 text-[11px] font-medium text-white/85 ring-1 ring-inset ring-white/10">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-orange" />
            {roleBadge}
          </div>
        </div>

        <p className="px-4 pb-2 pt-2 text-[10px] font-semibold uppercase tracking-wider text-white/40">{sectionLabel}</p>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-4" aria-label="Main navigation">
          {nav.map((item) => {
            const active = isNavActive(pathname, item.to);
            return (
              <Link
                key={item.to}
                href={item.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange",
                  active ? "bg-white/10 text-white shadow-xs" : "text-white/70 hover:bg-white/[0.06] hover:text-white",
                )}
              >
                {active && <span aria-hidden="true" className="absolute start-1.5 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-brand-orange" />}
                <item.icon className={cn("h-4 w-4 shrink-0 transition-colors", active ? "text-brand-orange" : "text-white/55 group-hover:text-white")} />
                <span className="truncate">{item.label}</span>
                {item.to.includes("approvals") && notes.length > 0 && (
                  <span className="ms-auto grid h-5 min-w-5 place-items-center rounded-full bg-brand-orange px-1.5 text-[10px] font-bold text-navy">
                    {notes.length}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-3.5">
          <div className="rounded-xl bg-white/[0.04] px-3 py-2.5 ring-1 ring-inset ring-white/10">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.18)]" />
              <p className="text-[11px] font-medium text-white/75">Connected to the Rawijli API</p>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-border/80 bg-card/85 px-4 backdrop-blur-xl sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {/* Mobile/tablet compact navigation */}
            <div className="flex items-center gap-2.5 md:hidden">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    className="grid h-10 w-10 place-items-center rounded-xl border border-border bg-card text-foreground shadow-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label="Open navigation"
                  >
                    <Menu className="h-5 w-5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-[80vh] w-64 overflow-y-auto p-2">
                  <div className="px-2 py-1.5 text-[11px] font-semibold text-muted-foreground">{roleBadge}</div>
                  {nav.map((item) => {
                    const active = isNavActive(pathname, item.to);
                    return (
                      <DropdownMenuItem
                        key={item.to}
                        onSelect={() => router.push(item.to)}
                        className={cn(active && "bg-primary/10 font-semibold text-primary-700 [&_svg]:text-primary-700")}
                      >
                        <item.icon className="h-4 w-4" /> {item.label}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
              <Link href={home} className="inline-flex" aria-label="Rawijli home">
                <Logo markOnly className="h-9 w-9" />
              </Link>
            </div>

            {/* Desktop contextual breadcrumb */}
            <div className="hidden items-center gap-2 text-sm md:flex">
              <span className="font-medium text-muted-foreground">{roleBadge}</span>
              {activeItem && (
                <>
                  <span className="text-muted-foreground/50">/</span>
                  <span className="font-semibold text-foreground">{activeItem.label}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <LanguageSwitcher />
            <ThemeToggle />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="relative grid h-9 w-9 place-items-center rounded-xl border border-border bg-card text-foreground shadow-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label="Notifications"
                >
                  <Bell className="h-4 w-4" />
                  {notes.length > 0 && <span className="absolute end-2.5 top-2 h-2 w-2 rounded-full bg-brand-orange ring-2 ring-card" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80 p-2">
                <div className="flex items-center justify-between px-2 py-1.5 text-xs font-semibold text-muted-foreground">
                  <span>Notifications</span>
                  {notes.length > 0 && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary-700">{notes.length}</span>}
                </div>
                {notes.length === 0 ? (
                  <div className="px-2 py-4 text-center text-sm text-muted-foreground">You&apos;re all caught up.</div>
                ) : (
                  notes.map((n) => (
                    <DropdownMenuItem
                      key={n.id}
                      onSelect={() => {
                        notifyService.markRead(n.id);
                        router.push(navTarget(n.href));
                      }}
                    >
                      <div className="flex flex-col items-start gap-0.5">
                        <span className="text-sm font-medium text-foreground">{n.title}</span>
                        <span className="text-xs leading-relaxed text-muted-foreground">{n.body}</span>
                      </div>
                    </DropdownMenuItem>
                  ))
                )}
                {notes.length > 0 && (
                  <DropdownMenuItem onSelect={() => notifyService.markAllRead()} className="mt-1 justify-center border-t border-border pt-2">
                    <span className="text-xs font-semibold text-primary-700">Mark all read</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-2 rounded-xl border border-transparent px-1.5 py-1 transition-colors hover:border-border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Avatar src={user.avatar ?? ""} alt={user.name} className="h-8 w-8" />
                  <span className="hidden text-start text-sm sm:block">
                    <span className="block font-semibold leading-tight text-foreground">{user.name}</span>
                    <span className="block text-[11px] text-muted-foreground">{user.title || user.role}</span>
                  </span>
                  <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 p-2">
                {role === "owner" && (
                  <DropdownMenuItem onSelect={() => router.push("/app/settings")}>
                    <Settings className="h-4 w-4" /> Workspace settings
                  </DropdownMenuItem>
                )}
                {role === "freelancer" && (
                  <DropdownMenuItem onSelect={() => router.push("/pro/profile")}>
                    <Users className="h-4 w-4" /> Profile &amp; portfolio
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => notifyService.markAllRead()}>Mark notices read</DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive focus:bg-red-500/10 data-[highlighted]:bg-red-500/10 [&_svg]:text-destructive"
                  onSelect={async () => {
                    await logout();
                    router.push("/");
                  }}
                >
                  <LogOut className="h-4 w-4" /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>
    </div>
  );
}

export function OwnerShell({ children }: { children: ReactNode }) {
  return <ShellFrame role="owner">{children}</ShellFrame>;
}

export function ProShell({ children }: { children: ReactNode }) {
  return <ShellFrame role="freelancer">{children}</ShellFrame>;
}

export function AdminShell({ children }: { children: ReactNode }) {
  return <ShellFrame role="admin">{children}</ShellFrame>;
}

export function PublicHeader() {
  const { user } = useAuth();
  const router = useRouter();
  return (
    <header className="sticky top-0 z-40 border-b border-border/70 bg-background/88 backdrop-blur-xl">
      <div className="mx-auto flex h-18 min-h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex shrink-0 items-center gap-3 sm:gap-7">
          <Link href="/" className="inline-flex shrink-0 items-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Rawijli home">
            <Logo size="md" className="hidden h-9 sm:inline-flex" />
            <span className="sm:hidden"><Logo size="sm" markOnly className="h-8 w-8" /></span>
          </Link>
          <nav className="hidden items-center gap-6 text-sm font-medium text-muted-foreground sm:flex" aria-label="Public">
            <Link href="/freelancers" className="transition-colors hover:text-foreground">
              Freelancers
            </Link>
            <Link href="/pricing" className="transition-colors hover:text-foreground">
              Pricing
            </Link>
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <div className="sm:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className="grid h-9 w-9 place-items-center rounded-xl border border-border bg-card text-foreground"
                  aria-label="Open navigation"
                >
                  <Menu className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem onSelect={() => { router.push("/freelancers"); }}>Freelancers</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { router.push("/pricing"); }}>Pricing</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <LanguageSwitcher />
          <ThemeToggle />

          {user ? (
            <Button asChild className="hidden sm:inline-flex">
              <Link href={homeFor(user.role)}>Open workspace</Link>
            </Button>
          ) : (
            <>
              <Button variant="ghost" className="hidden md:inline-flex" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
              <Button asChild size="default" className="px-3.5">
                <Link href="/register">Start free</Link>
              </Button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
