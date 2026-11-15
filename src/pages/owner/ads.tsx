import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Layers, MousePointerClick, Target, TrendingUp } from "lucide-react";
import { Bar, BarChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label } from "@/components/ui/input";
import { adsService, analyticsService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, number, pct, roas } from "@/lib/format";
import type { AnalyticsResult, CampaignStatus, Platform } from "@/types";

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

const objectives = ["Purchases", "Conversions", "App installs", "Reach", "Traffic", "Engagement"];

const statusVariant = (s: CampaignStatus) =>
  s === "active" ? "success" : s === "pending_approval" ? "warning" : s === "paused" ? "muted" : "outline";

const roasVariant = (n: number) => (n >= 2 ? "success" : n >= 1 ? "warning" : "destructive");

export function AdsManagerPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user!.workspaceId!;
  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [status, setStatus] = useState<CampaignStatus | "all">("all");
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", objective: "Purchases", dailyBudget: "80", platform: "meta" as Platform });
  const [from, setFrom] = useState(daysAgo(13));
  const [to, setTo] = useState(daysAgo(0));
  const [analytics, setAnalytics] = useState<AnalyticsResult | null>(null);

  useEffect(() => {
    let alive = true;
    analyticsService
      .get(ws, { from, to })
      .then((r) => alive && setAnalytics(r))
      .catch(() => alive && setAnalytics(null));
    return () => {
      alive = false;
    };
  }, [ws, from, to]);

  const all = useMemo(() => db.campaigns.filter((c) => c.workspaceId === ws), [db, ws]);
  const campaigns = useMemo(
    () =>
      all
        .filter((c) => platform === "all" || c.platform === platform)
        .filter((c) => status === "all" || c.status === status)
        .filter((c) => c.name.toLowerCase().includes(q.toLowerCase())),
    [all, platform, status, q],
  );

  const active = all.filter((c) => c.status === "active");

  const kpis = useMemo(() => {
    const spend = active.reduce((a, c) => a + c.spend, 0);
    const revenue = active.reduce((a, c) => a + c.revenue, 0);
    const impressions = active.reduce((a, c) => a + c.impressions, 0);
    const clicks = active.reduce((a, c) => a + c.clicks, 0);
    const conversions = active.reduce((a, c) => a + c.conversions, 0);
    return {
      spend,
      revenue,
      conversions,
      impressions,
      roas: spend ? revenue / spend : 0,
      ctr: impressions ? (clicks / impressions) * 100 : 0,
      cpc: clicks ? spend / clicks : 0,
    };
  }, [active]);

  const display = analytics
    ? {
        spend: analytics.kpis.spend,
        revenue: analytics.kpis.revenue,
        conversions: analytics.kpis.conversions,
        impressions: analytics.kpis.impressions,
        roas: analytics.kpis.roas,
        ctr: analytics.kpis.ctr,
        cpc: analytics.kpis.cpc,
      }
    : kpis;

  const seriesChart = analytics?.series.map((p) => ({ name: p.date, Spend: Math.round(p.spend), Revenue: Math.round(p.revenue) })) ?? [];

  function exportCsv() {
    window.open(analyticsService.exportUrl(ws, { from, to }), "_blank");
  }

  function saveReport() {
    analyticsService
      .createReport(ws, from, to, "pdf")
      .then((r) => window.open(analyticsService.downloadUrl(r.id), "_blank"))
      .catch((err) => toast.error((err as Error).message));
  }

  const roasChart = active.map((c) => ({ name: c.name, roas: Number(c.roas.toFixed(2)) }));

  const platformChart = (["meta", "tiktok"] as Platform[])
    .map((p) => {
      const cs = active.filter((c) => c.platform === p);
      return {
        name: p === "meta" ? "Meta" : "TikTok",
        Spend: Math.round(cs.reduce((a, c) => a + c.spend, 0)),
        Revenue: Math.round(cs.reduce((a, c) => a + c.revenue, 0)),
      };
    })
    .filter((r) => r.Spend > 0);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    await adsService.createDraft({
      workspaceId: ws,
      name: form.name,
      platform: form.platform,
      objective: form.objective,
      dailyBudget: Number(form.dailyBudget),
    });
    toast.success("Draft campaign saved");
    setForm({ name: "", objective: "Purchases", dailyBudget: "80", platform: "meta" });
    setOpen(false);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Unified ads manager</h1>
          <p className="text-sm text-muted-foreground">Meta + TikTok campaigns, ad sets and ads in one view.</p>
        </div>
        <div className="flex items-center gap-2">
          <Input type="date" className="w-36" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="text-muted-foreground">→</span>
          <Input type="date" className="w-36" value={to} onChange={(e) => setTo(e.target.value)} />
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="mr-1 h-4 w-4" /> Export CSV
          </Button>
          <Button variant="outline" size="sm" onClick={saveReport}>
            PDF report
          </Button>
          <Button onClick={() => setOpen(true)}>New campaign</Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {[
          { icon: Layers, label: "Spend", value: money(display.spend), sub: `${active.length} active` },
          { icon: TrendingUp, label: "Revenue", value: money(display.revenue), sub: `${display.conversions} conversions` },
          { icon: Target, label: "ROAS", value: roas(display.roas), sub: "blended" },
          { icon: MousePointerClick, label: "CTR", value: pct(display.ctr), sub: "clicks / imps" },
          { icon: null, label: "CPC", value: money(display.cpc), sub: "avg cost" },
          { icon: null, label: "Impressions", value: number(display.impressions), sub: "reach signal" },
        ].map((k) => (
          <Card key={k.label}>
            <CardHeader className="pb-2">
              <p className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                {k.icon && <k.icon className="h-3.5 w-3.5" />}
                {k.label}
              </p>
              <CardTitle className="text-xl">{k.value}</CardTitle>
              <p className="text-[11px] text-muted-foreground">{k.sub}</p>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Search campaigns" value={q} onChange={(e) => setQ(e.target.value)} />
        {(["all", "meta", "tiktok"] as const).map((p) => (
          <Button key={p} size="sm" variant={platform === p ? "default" : "outline"} onClick={() => setPlatform(p)}>
            {p === "all" ? "All platforms" : p}
          </Button>
        ))}
        {(["all", "active", "paused", "draft", "pending_approval"] as const).map((s) => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>
            {s.replace("_", " ")}
          </Button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>ROAS by campaign</CardTitle>
            <p className="text-xs text-muted-foreground">Active campaigns · higher is better</p>
          </CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={roasChart}>
                <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-16} textAnchor="end" height={58} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
                <Bar dataKey="roas" fill="#6a37f7" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Spend vs revenue by platform</CardTitle>
            <p className="text-xs text-muted-foreground">Where budget is actually returning</p>
          </CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={platformChart}>
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
                <Legend />
                <Bar dataKey="Spend" fill="#6a37f7" radius={[6, 6, 0, 0]} />
                <Bar dataKey="Revenue" fill="#e1459a" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Spend & revenue over the selected range</CardTitle>
            <p className="text-xs text-muted-foreground">Daily totals from the analytics service</p>
          </CardHeader>
          <CardContent className="h-56">
            {seriesChart.length === 0 ? (
              <p className="py-16 text-center text-sm text-muted-foreground">No metric points in this range.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={seriesChart}>
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} interval="preserveStartEnd" />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} />
                  <Legend />
                  <Bar dataKey="Spend" fill="#6a37f7" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Revenue" fill="#e1459a" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-left text-sm">
          <thead className="border-b bg-muted/60 text-xs uppercase text-muted-foreground">
            <tr>
              {["Campaign", "Platform", "Status", "Budget/d", "Spend", "ROAS", "CTR", "CPC", ""].map((h) => (
                <th key={h} className="px-3 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => {
              const sets = db.adSets.filter((a) => a.campaignId === c.id);
              const isOpen = expanded === c.id;
              return (
                <Fragment key={c.id}>
                  <tr className="cursor-pointer border-b last:border-0 hover:bg-muted/40" onClick={() => setExpanded(isOpen ? null : c.id)}>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        {isOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                        <div>
                          <p className="font-medium">{c.name}</p>
                          <p className="text-xs text-muted-foreground">{c.objective}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3">
                      <Badge variant={c.platform === "meta" ? "meta" : "tiktok"}>{c.platform}</Badge>
                    </td>
                    <td className="px-3">
                      <Badge variant={statusVariant(c.status)}>{c.status.replace("_", " ")}</Badge>
                    </td>
                    <td className="px-3">{money(c.dailyBudget)}</td>
                    <td className="px-3">{money(c.spend)}</td>
                    <td className="px-3">
                      <Badge variant={roasVariant(c.roas)}>{roas(c.roas)}</Badge>
                    </td>
                    <td className="px-3">{pct(c.ctr)}</td>
                    <td className="px-3">{money(c.cpc)}</td>
                    <td className="px-3 text-right">
                      {(c.status === "active" || c.status === "paused") && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            adsService.toggleCampaign(c.id).then(() => toast("Status updated"));
                          }}
                        >
                          {c.status === "active" ? "Pause" : "Resume"}
                        </Button>
                      )}
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="border-b bg-muted/20">
                      <td colSpan={9} className="px-4 py-3">
                        <div className="space-y-3">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">Ad sets & ads</p>
                          {sets.length === 0 && <p className="text-sm text-muted-foreground">No ad sets yet — draft one to structure targeting.</p>}
                          {sets.map((set) => {
                            const ads = db.ads.filter((ad) => ad.adSetId === set.id);
                            return (
                              <div key={set.id} className="rounded-lg border bg-card p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <p className="text-sm font-semibold">{set.name}</p>
                                    <p className="text-xs text-muted-foreground">{set.targeting}</p>
                                  </div>
                                  <div className="flex items-center gap-3 text-xs text-muted-foreground">
                                    <span>Budget {money(set.dailyBudget)}/d</span>
                                    <span>Spend {money(set.spend)}</span>
                                    <Badge variant={roasVariant(set.roas)}>{roas(set.roas)}</Badge>
                                  </div>
                                </div>
                                {ads.length > 0 && (
                                  <div className="mt-3 overflow-hidden rounded-lg border">
                                    <table className="w-full text-xs">
                                      <thead className="bg-muted/60 text-left uppercase text-[10px] text-muted-foreground">
                                        <tr>
                                          <th className="px-2 py-1.5">Ad</th>
                                          <th className="px-2 py-1.5">Format</th>
                                          <th className="px-2 py-1.5">Headline</th>
                                          <th className="px-2 py-1.5">CTR</th>
                                          <th className="px-2 py-1.5">ROAS</th>
                                          <th className="px-2 py-1.5">Status</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {ads.map((ad) => (
                                          <tr key={ad.id} className="border-t">
                                            <td className="px-2 py-1.5 font-medium">{ad.name}</td>
                                            <td className="px-2 py-1.5">{ad.format}</td>
                                            <td className="px-2 py-1.5">{ad.headline}</td>
                                            <td className="px-2 py-1.5">{pct(ad.ctr)}</td>
                                            <td className="px-2 py-1.5">{roas(ad.roas)}</td>
                                            <td className="px-2 py-1.5">
                                              <Badge variant="muted">{ad.status}</Badge>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {campaigns.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-8 text-center text-sm text-muted-foreground">
                  No campaigns match your filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Draft a campaign</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">Save as a draft, then activate it — or leave it for a freelancer to refine.</p>
          <form className="mt-4 space-y-3" onSubmit={create}>
            <div className="space-y-1">
              <Label>Name</Label>
              <Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Prospecting — Serum Launch" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Platform</Label>
                <Select value={form.platform} onValueChange={(v) => setForm({ ...form, platform: v as Platform })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="meta">Meta</SelectItem>
                    <SelectItem value="tiktok">TikTok</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Objective</Label>
                <Select value={form.objective} onValueChange={(v) => setForm({ ...form, objective: v })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {objectives.map((o) => (
                      <SelectItem key={o} value={o}>
                        {o}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>Daily budget (USD)</Label>
              <Input type="number" min="1" value={form.dailyBudget} onChange={(e) => setForm({ ...form, dailyBudget: e.target.value })} />
            </div>
            <Button type="submit" className="w-full">
              Save draft
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
