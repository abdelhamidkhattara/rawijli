"use client";

import Link from "next/link";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Bot, Sparkles, TrendingUp, Wallet, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader, StatCard } from "@/components/ui/patterns";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, pct, roas } from "@/lib/format";

export default function OverviewPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  if (!user || !ws) return null;

  const campaigns = db.campaigns.filter((c) => c.workspaceId === ws && c.status === "active");
  const spend = campaigns.reduce((a, c) => a + c.spend, 0);
  const revenue = campaigns.reduce((a, c) => a + c.revenue, 0);
  const pending = db.approvals.filter((a) => a.workspaceId === ws && a.status === "pending");
  const series = db.series[ws] ?? [];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const workspaceName = db.workspaces.find((w) => w.id === ws)?.name;

  const kpis = [
    { label: "Spend (active)", value: money(spend), icon: Wallet },
    { label: "Revenue", value: money(revenue), icon: TrendingUp },
    { label: "Blended ROAS", value: roas(spend ? revenue / spend : 0), icon: Zap },
    { label: "AI credits", value: `${user.aiCreditsUsed}/${user.aiCreditsLimit}`, icon: Bot },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={workspaceName}
        title={<>{greeting}, {user.name.split(" ")[0]}</>}
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/app/approvals">{pending.length} in approval queue</Link>
            </Button>
            <Button asChild>
              <Link href="/app/copilot">
                <Sparkles className="h-4 w-4" /> Ask copilot
              </Link>
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => (
          <StatCard key={k.label} label={k.label} value={k.value} icon={k.icon} />
        ))}
      </div>

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Spend vs revenue · 14 days</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">Daily performance from workspace metric points</p>
          </div>
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-navy dark:bg-[#9c95d6]" /> Spend
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-brand-orange" /> Revenue
            </span>
          </div>
        </CardHeader>
        <CardContent className="h-64 pt-0">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="rwSpendGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-navy)" stopOpacity={0.18} />
                  <stop offset="95%" stopColor="var(--chart-navy)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="rwRevenueGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#FF5938" stopOpacity={0.24} />
                  <stop offset="95%" stopColor="#FF5938" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(128, 128, 160, 0.16)" />
              <XAxis dataKey="date" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} minTickGap={24} />
              <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} width={44} />
              <Tooltip />
              <Area type="monotone" dataKey="spend" stroke="var(--chart-navy)" strokeWidth={2.2} fill="url(#rwSpendGrad)" />
              <Area type="monotone" dataKey="revenue" stroke="#FF5938" strokeWidth={2.4} fill="url(#rwRevenueGrad)" />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Campaigns needing a look</CardTitle>
          <Button variant="link" size="sm" asChild>
            <Link href="/app/ads">Ads manager</Link>
          </Button>
        </CardHeader>
        <CardContent className="space-y-2.5">
          {campaigns
            .slice()
            .sort((a, b) => a.roas - b.roas)
            .map((c) => (
              <Link
                key={c.id}
                href="/app/ads"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/30 px-4 py-3 text-sm transition-colors hover:border-primary/30 hover:bg-muted/60"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-foreground">{c.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {c.platform} · {money(c.spend)} spend · CTR {pct(c.ctr)}
                  </p>
                </div>
                <Badge variant={c.roas < 1 ? "destructive" : "success"}>{roas(c.roas)}</Badge>
              </Link>
            ))}
          {campaigns.length === 0 && <p className="py-4 text-sm text-muted-foreground">No active campaigns yet.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
