import { Link, NavLink, Outlet, useNavigate } from "react-router-dom";
import {
  Bell,
  Bot,
  Briefcase,
  CalendarClock,
  CircleHelp,
  Gavel,
  LayoutDashboard,
  Link2,
  LogOut,
  Megaphone,
  Menu,
  Shield,
  Store,
  Users,
  Wallet,
} from "lucide-react";
import { Logo } from "./brand";
import { Avatar, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/misc";
import { Button } from "./ui/button";
import { useAuth, homeFor } from "@/state/auth";
import { notifyService } from "@/services";
import { useDb } from "@/hooks/use-db";
import { LanguageSwitcher } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Role } from "@/types";

const nav: Record<Role, { to: string; label: string; icon: typeof Bot }[]> = {
  owner: [
    { to: "/app", label: "Overview", icon: LayoutDashboard },
    { to: "/app/ads", label: "Ads manager", icon: Megaphone },
    { to: "/app/copilot", label: "Copilot studio", icon: Bot },
    { to: "/app/connections", label: "Connections", icon: Link2 },
    { to: "/app/marketplace", label: "Marketplace", icon: Store },
    { to: "/app/jobs", label: "Job briefs", icon: Briefcase },
    { to: "/app/team", label: "Access", icon: Users },
    { to: "/app/approvals", label: "Approvals", icon: Shield },
    { to: "/app/messages", label: "Messages", icon: CircleHelp },
  ],
  freelancer: [
    { to: "/pro", label: "Desk", icon: LayoutDashboard },
    { to: "/pro/jobs", label: "Job board", icon: Briefcase },
    { to: "/pro/contracts", label: "Contracts", icon: Wallet },
    { to: "/pro/profile", label: "Profile", icon: Users },
    { to: "/pro/deliverables", label: "Deliverables", icon: CalendarClock },
    { to: "/pro/messages", label: "Messages", icon: CircleHelp },
  ],
  admin: [
    { to: "/admin", label: "Platform", icon: LayoutDashboard },
    { to: "/admin/users", label: "Users", icon: Users },
    { to: "/admin/vetting", label: "Vetting", icon: Shield },
    { to: "/admin/disputes", label: "Disputes", icon: Gavel },
  ],
};

export function AppShell({ role }: { role: Role }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const db = useDb();
  const notes = user ? db.notifications.filter((n) => n.userId === user.id && !n.read) : [];

  return (
    <div className="flex min-h-screen bg-background">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-card md:flex">
        <div className="px-4 py-4">
          <Link to={homeFor(role)}>
            <Logo />
          </Link>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {nav[role].map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === "/app" || item.to === "/pro" || item.to === "/admin"}
              className={({ isActive }) =>
                cn(
                  "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
                  isActive && "bg-primary/10 text-primary-700 hover:bg-primary/10 hover:text-primary-700",
                )
              }
            >
              <item.icon className="h-4 w-4" />
              {item.label}
              {item.to.includes("approvals") && notes.length > 0 && (
                <span className="ml-auto grid h-5 min-w-5 place-items-center rounded-full bg-accent px-1 text-[10px] text-white">
                  {notes.length}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <p className="px-5 pb-4 text-[11px] text-muted-foreground">Connected to the Laravel API</p>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b bg-card/80 px-4 backdrop-blur">
          <div className="flex items-center gap-2 md:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="grid h-10 w-10 place-items-center rounded-md hover:bg-muted">
                  <Menu className="h-5 w-5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                {nav[role].map((item) => (
                  <DropdownMenuItem key={item.to} onSelect={() => navigate(item.to)}>
                    <item.icon className="h-4 w-4" /> {item.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Link to={homeFor(role)}>
              <Logo />
            </Link>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <LanguageSwitcher />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="relative grid h-10 w-10 place-items-center rounded-md hover:bg-muted">
                  <Bell className="h-4 w-4" />
                  {notes.length > 0 && <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-accent" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80">
                <div className="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notifications</div>
                {notes.length === 0 ? (
                  <div className="px-2 py-3 text-sm text-muted-foreground">You're all caught up.</div>
                ) : (
                  notes.map((n) => (
                    <DropdownMenuItem
                      key={n.id}
                      onSelect={() => {
                        notifyService.markRead(n.id);
                        navigate(n.href);
                      }}
                    >
                      <div className="flex flex-col items-start gap-0.5">
                        <span className="text-sm font-medium">{n.title}</span>
                        <span className="text-xs text-muted-foreground">{n.body}</span>
                      </div>
                    </DropdownMenuItem>
                  ))
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-muted">
                  <Avatar src={user!.avatar} alt={user!.name} />
                  <span className="hidden text-left text-sm sm:block">
                    <span className="block font-medium leading-tight">{user!.name}</span>
                    <span className="text-xs text-muted-foreground">{user!.title || user!.role}</span>
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => {
                    notes.forEach((n) => notifyService.markRead(n.id));
                  }}
                >
                  Mark notices read
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    logout();
                    navigate("/");
                  }}
                >
                  <LogOut className="h-4 w-4" /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export function PublicHeader() {
  const { user } = useAuth();
  return (
    <header className="sticky top-0 z-40 border-b bg-white/80 backdrop-blur">
      <div className="container flex h-16 items-center justify-between">
        <Link to="/">
          <Logo />
        </Link>
        <nav className="hidden items-center gap-6 text-sm font-medium text-muted-foreground md:flex">
          <Link to="/freelancers" className="hover:text-foreground">
            Freelancers
          </Link>
          <Link to="/pricing" className="hover:text-foreground">
            Pricing
          </Link>
        </nav>
        <div className="flex items-center gap-2">
          <LanguageSwitcher />
          {user ? (
            <Button asChild>
              <Link to={homeFor(user.role)}>Open workspace</Link>
            </Button>
          ) : (
            <>
              <Button variant="ghost" asChild>
                <Link to="/login">Sign in</Link>
              </Button>
              <Button asChild>
                <Link to="/register">Start free</Link>
              </Button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
