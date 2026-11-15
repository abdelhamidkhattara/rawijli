import { Link } from "react-router-dom";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, pct, roas } from "@/lib/format";

export function OwnerOverview() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user!.workspaceId!;
  const campaigns = db.campaigns.filter((c) => c.workspaceId === ws && c.status === "active");
  const spend = campaigns.reduce((a, c) => a + c.spend, 0);
  const revenue = campaigns.reduce((a, c) => a + c.revenue, 0);
  const pending = db.approvals.filter((a) => a.workspaceId === ws && a.status === "pending");
  const series = db.series[ws] ?? [];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{db.workspaces.find((w) => w.id === ws)?.name}</p>
          <h1 className="font-display text-2xl font-bold">{greeting}, {user!.name.split(" ")[0]}</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild>
            <Link to="/app/approvals">{pending.length} in approval queue</Link>
          </Button>
          <Button asChild>
            <Link to="/app/copilot">Ask copilot</Link>
          </Button>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Spend (active)", money(spend)],
          ["Revenue", money(revenue)],
          ["Blended ROAS", roas(spend ? revenue / spend : 0)],
          ["AI credits", `${user!.aiCreditsUsed}/${user!.aiCreditsLimit}`],
        ].map(([k, v]) => (
          <Card key={k}>
            <CardHeader>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{k}</p>
              <CardTitle className="text-2xl">{v}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Spend vs revenue · 14 days</CardTitle>
        </CardHeader>
        <CardContent className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series}>
              <XAxis dataKey="date" hide />
              <Tooltip />
              <Area type="monotone" dataKey="spend" stroke="#6a37f7" fill="#6a37f7" fillOpacity={0.12} />
              <Area type="monotone" dataKey="revenue" stroke="#e1459a" fill="#e1459a" fillOpacity={0.1} />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Campaigns needing a look</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {campaigns
            .slice()
            .sort((a, b) => a.roas - b.roas)
            .map((c) => (
              <div key={c.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {c.platform} · {money(c.spend)} spend · CTR {pct(c.ctr)}
                  </p>
                </div>
                <Badge variant={c.roas < 1 ? "destructive" : "success"}>{roas(c.roas)}</Badge>
              </div>
            ))}
        </CardContent>
      </Card>
    </div>
  );
}
