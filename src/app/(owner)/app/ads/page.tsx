"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Layers, MousePointerClick, Target, TrendingUp } from "lucide-react";
import { Bar, BarChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { adsService, analyticsService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { money, number, pct, roas } from "@/lib/format";
import type { Ad, AdSet, AnalyticsResult, Campaign, CampaignStatus, Paginated, Platform } from "@/shared/types/domain";

type BadgeVariant = "default" | "accent" | "success" | "warning" | "destructive" | "outline" | "muted" | "meta" | "tiktok";
type AdFormat = "image" | "video" | "carousel" | "text";
type AdSetStatus = "draft" | "active" | "paused";

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

const objectives = ["Purchases", "Conversions", "App installs", "Reach", "Traffic", "Engagement"];
const adFormats: AdFormat[] = ["image", "video", "carousel", "text"];
const adSetStatusOptions: AdSetStatus[] = ["draft", "active", "paused"];

function statusVariant(s: CampaignStatus): BadgeVariant {
  return s === "active" ? "success" : s === "pending_approval" ? "warning" : s === "paused" ? "muted" : "outline";
}

function roasVariant(n: number): BadgeVariant {
  return n >= 2 ? "success" : n >= 1 ? "warning" : "destructive";
}

function adSetStatusValue(s: CampaignStatus): AdSetStatus {
  return s === "active" || s === "paused" ? s : "draft";
}

type SetDialog = { mode: "create"; campaignId: string } | { mode: "edit"; adSet: AdSet };
type AdDialog = { mode: "create"; adSetId: string } | { mode: "edit"; ad: Ad };

export default function AdsManagerPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [status, setStatus] = useState<CampaignStatus | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<Campaign> | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", objective: "Purchases", dailyBudget: "80", platform: "meta" as Platform });
  const [creating, setCreating] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [from, setFrom] = useState(daysAgo(13));
  const [to, setTo] = useState(daysAgo(0));
  const [objectiveFilter, setObjectiveFilter] = useState<string>("all");
  const [connectionFilter, setConnectionFilter] = useState<string>("all");
  const [analytics, setAnalytics] = useState<AnalyticsResult | null>(null);

  const [budgetFor, setBudgetFor] = useState<Campaign | null>(null);
  const [budgetForm, setBudgetForm] = useState({ amount: "", reason: "" });
  const [savingBudget, setSavingBudget] = useState(false);

  const [setDialog, setSetDialog] = useState<SetDialog | null>(null);
  const [adSetForm, setAdSetForm] = useState({ name: "", targeting: "", dailyBudget: "50", status: "draft" as AdSetStatus });
  const [savingSet, setSavingSet] = useState(false);

  const [adDialog, setAdDialog] = useState<AdDialog | null>(null);
  const [adForm, setAdForm] = useState({
    name: "",
    format: "image" as AdFormat,
    headline: "",
    primaryText: "",
    destinationUrl: "",
    status: "draft" as AdSetStatus,
  });
  const [savingAd, setSavingAd] = useState(false);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    analyticsService
      .get(ws, {
        from,
        to,
        platform,
        status,
        objective: objectiveFilter !== "all" ? objectiveFilter : undefined,
        connectionId: connectionFilter !== "all" ? connectionFilter : undefined,
        q: debouncedQ,
      })
      .then((r) => {
        if (alive) setAnalytics(r);
      })
      .catch((err) => {
        if (!alive) return;
        setAnalytics(null);
        toast.error((err as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [ws, from, to, platform, status, objectiveFilter, connectionFilter, debouncedQ, db]);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setListLoading(true);
      await adsService
        .list({ workspaceId: ws, platform, status, q: debouncedQ, page, perPage: 10 })
        .then((res) => {
          if (!alive) return;
          if (res.items.length === 0 && page > 1 && res.meta.totalPages < page) {
            setPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setResult(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setListLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [ws, platform, status, debouncedQ, page, db]);

  const all = useMemo(() => db.campaigns.filter((c) => c.workspaceId === ws), [db, ws]);
  const active = useMemo(() => all.filter((c) => c.status === "active"), [all]);
  const campaigns = result?.items ?? [];

  const fallbackKpis = useMemo(() => {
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
      clicks,
      roas: spend ? revenue / spend : 0,
      ctr: impressions ? (clicks / impressions) * 100 : 0,
      cpc: clicks ? spend / clicks : 0,
      cpm: impressions ? (spend / impressions) * 1000 : 0,
    };
  }, [active]);

  const display = analytics
    ? {
        spend: analytics.kpis.spend,
        revenue: analytics.kpis.revenue,
        conversions: analytics.kpis.conversions,
        impressions: analytics.kpis.impressions,
        clicks: analytics.kpis.clicks,
        roas: analytics.kpis.roas,
        ctr: analytics.kpis.ctr,
        cpc: analytics.kpis.cpc,
        cpm: analytics.kpis.cpm,
      }
    : fallbackKpis;

  const workspaceConnections = useMemo(() => db.connections.filter((c) => c.workspaceId === ws), [db.connections, ws]);

  const seriesChart =
    analytics?.series.map((p) => ({ name: p.date, Spend: Math.round(p.spend), Revenue: Math.round(p.revenue) })) ?? [];

  const roasSource = analytics ? analytics.campaigns.filter((c) => c.status === "active") : active;
  const roasChart = roasSource.map((c) => ({ name: c.name, roas: Number(c.roas.toFixed(2)) }));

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

  if (!user || !ws) return null;

  function choosePlatform(p: Platform | "all") {
    setPlatform(p);
    setPage(1);
  }

  function chooseStatus(s: CampaignStatus | "all") {
    setStatus(s);
    setPage(1);
  }

  function triggerDownload(url: string) {
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function exportCsv() {
    triggerDownload(
      analyticsService.exportUrl(ws, {
        from,
        to,
        platform,
        status,
        objective: objectiveFilter !== "all" ? objectiveFilter : undefined,
        connectionId: connectionFilter !== "all" ? connectionFilter : undefined,
        q: debouncedQ,
      }),
    );
  }

  async function saveReport() {
    setReportBusy(true);
    try {
      const r = await analyticsService.createReport(ws, from, to, "pdf", {
        platform: platform !== "all" ? platform : undefined,
        status: status !== "all" ? status : undefined,
        objective: objectiveFilter !== "all" ? objectiveFilter : undefined,
        connectionId: connectionFilter !== "all" ? connectionFilter : undefined,
      });
      triggerDownload(analyticsService.downloadUrl(r.id));
      toast.success("PDF report ready");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setReportBusy(false);
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const name = form.name.trim();
    const dailyBudget = Number(form.dailyBudget);
    if (!name) {
      toast.error("Campaign name is required.");
      return;
    }
    if (!Number.isFinite(dailyBudget) || dailyBudget <= 0) {
      toast.error("Enter a positive daily budget.");
      return;
    }
    setCreating(true);
    try {
      const campaign = await adsService.createDraft({
        workspaceId: ws,
        name,
        platform: form.platform,
        objective: form.objective,
        dailyBudget,
      });
      toast.success(campaign.status === "active" ? "Campaign launched" : "Draft saved");
      setForm({ name: "", objective: "Purchases", dailyBudget: "80", platform: "meta" });
      setOpen(false);
      setPage(1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function toggle(c: Campaign) {
    setBusyId(c.id);
    const wasActive = c.status === "active";
    try {
      await adsService.toggleCampaign(c.id);
      toast.success(wasActive ? "Campaign paused" : "Campaign resumed");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  function openBudget(c: Campaign) {
    setBudgetFor(c);
    setBudgetForm({ amount: String(c.dailyBudget), reason: "" });
  }

  async function saveBudget(e: React.FormEvent) {
    e.preventDefault();
    if (!budgetFor) return;
    const amount = Number(budgetForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a positive daily budget.");
      return;
    }
    setSavingBudget(true);
    try {
      const res = await adsService.requestBudgetChange(budgetFor.id, amount, budgetForm.reason.trim() || undefined);
      if (res.applied) toast.success("Budget updated");
      else toast("Budget change sent to the approval queue");
      setBudgetFor(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingBudget(false);
    }
  }

  function openCreateSet(campaignId: string) {
    setAdSetForm({ name: "", targeting: "", dailyBudget: "50", status: "draft" });
    setSetDialog({ mode: "create", campaignId });
  }

  function openEditSet(adSet: AdSet) {
    setAdSetForm({
      name: adSet.name,
      targeting: adSet.targeting ?? "",
      dailyBudget: String(adSet.dailyBudget),
      status: adSetStatusValue(adSet.status),
    });
    setSetDialog({ mode: "edit", adSet });
  }

  async function saveSet(e: React.FormEvent) {
    e.preventDefault();
    if (!setDialog) return;
    const name = adSetForm.name.trim();
    const dailyBudget = Number(adSetForm.dailyBudget);
    if (!name) {
      toast.error("Ad set name is required.");
      return;
    }
    if (!Number.isFinite(dailyBudget) || dailyBudget < 0) {
      toast.error("Enter a valid daily budget.");
      return;
    }
    setSavingSet(true);
    try {
      const payload = {
        name,
        targeting: adSetForm.targeting.trim() || null,
        dailyBudget,
        status: adSetForm.status,
      };
      if (setDialog.mode === "create") {
        await adsService.createAdSet(setDialog.campaignId, payload);
        toast.success("Ad set created");
      } else {
        await adsService.updateAdSet(setDialog.adSet.id, payload);
        toast.success("Ad set updated");
      }
      setSetDialog(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingSet(false);
    }
  }

  async function removeSet(adSet: AdSet) {
    if (!window.confirm(`Delete ad set "${adSet.name}" and its ads?`)) return;
    setBusyId(adSet.id);
    try {
      await adsService.deleteAdSet(adSet.id);
      if (setDialog?.mode === "edit" && setDialog.adSet.id === adSet.id) setSetDialog(null);
      toast.success("Ad set deleted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  function openCreateAd(adSetId: string) {
    setAdForm({ name: "", format: "image", headline: "", primaryText: "", destinationUrl: "", status: "draft" });
    setAdDialog({ mode: "create", adSetId });
  }

  function openEditAd(ad: Ad) {
    setAdForm({
      name: ad.name,
      format: adFormats.includes(ad.format as AdFormat) ? (ad.format as AdFormat) : "image",
      headline: ad.headline ?? "",
      primaryText: ad.primaryText ?? "",
      destinationUrl: ad.destinationUrl ?? "",
      status: adSetStatusValue(ad.status),
    });
    setAdDialog({ mode: "edit", ad });
  }

  async function saveAd(e: React.FormEvent) {
    e.preventDefault();
    if (!adDialog) return;
    const name = adForm.name.trim();
    const destinationUrl = adForm.destinationUrl.trim();
    if (!name) {
      toast.error("Ad name is required.");
      return;
    }
    if (destinationUrl && !/^https?:\/\//i.test(destinationUrl)) {
      toast.error("Destination URL must start with http:// or https://");
      return;
    }
    setSavingAd(true);
    try {
      const payload = {
        name,
        format: adForm.format,
        headline: adForm.headline.trim() || null,
        primaryText: adForm.primaryText.trim() || null,
        destinationUrl: destinationUrl || null,
        status: adForm.status,
      };
      if (adDialog.mode === "create") {
        await adsService.createAd(adDialog.adSetId, payload);
        toast.success("Ad created");
      } else {
        await adsService.updateAd(adDialog.ad.id, payload);
        toast.success("Ad updated");
      }
      setAdDialog(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingAd(false);
    }
  }

  async function removeAd(ad: Ad) {
    if (!window.confirm(`Delete ad "${ad.name}"?`)) return;
    setBusyId(ad.id);
    try {
      await adsService.deleteAd(ad.id);
      if (adDialog?.mode === "edit" && adDialog.ad.id === ad.id) setAdDialog(null);
      toast.success("Ad deleted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Unified ads manager</h1>
          <p className="text-sm text-muted-foreground">Meta + TikTok campaigns, ad sets and ads in one view.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="date" className="w-36" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="text-muted-foreground">→</span>
          <Input type="date" className="w-36" value={to} onChange={(e) => setTo(e.target.value)} />
          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="mr-1 h-4 w-4" /> Export CSV
          </Button>
          <Button variant="outline" size="sm" disabled={reportBusy} onClick={saveReport}>
            {reportBusy ? "Generating…" : "PDF report"}
          </Button>
          <Button onClick={() => setOpen(true)}>New campaign</Button>
        </div>
      </div>

      {analytics?.kpis.previous && (
        <p className="text-xs text-muted-foreground">
          {`Previous period comparison · Spend ${money(analytics.kpis.previous.spend)} · Revenue ${money(analytics.kpis.previous.revenue)} · ROAS ${roas(analytics.kpis.previous.roas)}`}
        </p>
      )}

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

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: "Clicks", value: number(display.clicks), sub: "in selected range / filter" },
          { label: "CPM", value: money(display.cpm), sub: "cost per 1,000 impressions" },
          { label: "Conversions", value: number(display.conversions), sub: "attributed conversions" },
        ].map((k) => (
          <Card key={k.label}>
            <CardHeader className="pb-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{k.label}</p>
              <CardTitle className="text-xl">{k.value}</CardTitle>
              <p className="text-[11px] text-muted-foreground">{k.sub}</p>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search campaigns"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select value={objectiveFilter} onValueChange={setObjectiveFilter}>
          <SelectTrigger className="w-40">
            <SelectValue placeholder="Objective" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All objectives</SelectItem>
            {objectives.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={connectionFilter} onValueChange={setConnectionFilter}>
          <SelectTrigger className="w-52">
            <SelectValue placeholder="Connection" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All connections</SelectItem>
            {workspaceConnections.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(["all", "meta", "tiktok"] as const).map((p) => (
          <Button key={p} size="sm" variant={platform === p ? "default" : "outline"} onClick={() => choosePlatform(p)}>
            {p === "all" ? "All platforms" : p}
          </Button>
        ))}
        {(["all", "active", "paused", "draft", "pending_approval"] as const).map((s) => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => chooseStatus(s)}>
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
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} interval={0} angle={-16} textAnchor="end" height={58} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "rgba(255,89,56,0.06)" }} />
                <Bar dataKey="roas" fill="var(--chart-orange)" radius={[6, 6, 0, 0]} maxBarSize={44} />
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
                <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "rgba(255,89,56,0.06)" }} />
                <Legend />
                <Bar dataKey="Spend" fill="var(--chart-navy)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                <Bar dataKey="Revenue" fill="var(--chart-orange)" radius={[6, 6, 0, 0]} maxBarSize={36} />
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
                  <YAxis tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: "rgba(255,89,56,0.06)" }} />
                  <Legend />
                  <Bar dataKey="Spend" fill="var(--chart-navy)" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Revenue" fill="var(--chart-orange)" radius={[4, 4, 0, 0]} />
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
                    <td className="px-3 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1.5">
                        {(c.status === "active" || c.status === "paused") && (
                          <Button size="sm" variant="outline" disabled={busyId === c.id} onClick={() => toggle(c)}>
                            {c.status === "active" ? "Pause" : "Resume"}
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => openBudget(c)}>
                          Budget
                        </Button>
                      </div>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="border-b bg-muted/20">
                      <td colSpan={9} className="px-4 py-3">
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-semibold uppercase text-muted-foreground">Ad sets & ads</p>
                            <Button size="sm" variant="outline" onClick={() => openCreateSet(c.id)}>
                              Add ad set
                            </Button>
                          </div>
                          {sets.length === 0 && <p className="text-sm text-muted-foreground">No ad sets yet — draft one to structure targeting.</p>}
                          {sets.map((set) => {
                            const ads = db.ads.filter((ad) => ad.adSetId === set.id);
                            return (
                              <div key={set.id} className="rounded-lg border bg-card p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div>
                                    <div className="flex items-center gap-2">
                                      <p className="text-sm font-semibold">{set.name}</p>
                                      <Badge variant={statusVariant(set.status)}>{set.status.replace("_", " ")}</Badge>
                                    </div>
                                    <p className="text-xs text-muted-foreground">{set.targeting || "No targeting set"}</p>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                                    <span>Budget {money(set.dailyBudget)}/d</span>
                                    <span>Spend {money(set.spend)}</span>
                                    <Badge variant={roasVariant(set.roas)}>{roas(set.roas)}</Badge>
                                    <div className="flex items-center gap-1.5">
                                      <Button size="sm" variant="outline" onClick={() => openCreateAd(set.id)}>
                                        Add ad
                                      </Button>
                                      <Button size="sm" variant="outline" onClick={() => openEditSet(set)}>
                                        Edit
                                      </Button>
                                      <Button size="sm" variant="outline" disabled={busyId === set.id} onClick={() => removeSet(set)}>
                                        Delete
                                      </Button>
                                    </div>
                                  </div>
                                </div>
                                {ads.length > 0 && (
                                  <div className="mt-3 overflow-x-auto rounded-lg border">
                                    <table className="w-full text-xs">
                                      <thead className="bg-muted/60 text-left uppercase text-[10px] text-muted-foreground">
                                        <tr>
                                          <th className="px-2 py-1.5">Ad</th>
                                          <th className="px-2 py-1.5">Format</th>
                                          <th className="px-2 py-1.5">Headline</th>
                                          <th className="px-2 py-1.5">CTR</th>
                                          <th className="px-2 py-1.5">ROAS</th>
                                          <th className="px-2 py-1.5">Status</th>
                                          <th className="px-2 py-1.5 text-right">Actions</th>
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
                                            <td className="px-2 py-1.5">
                                              <div className="flex justify-end gap-1">
                                                <Button size="sm" variant="outline" className="h-7 px-2 text-[11px]" onClick={() => openEditAd(ad)}>
                                                  Edit
                                                </Button>
                                                <Button
                                                  size="sm"
                                                  variant="outline"
                                                  className="h-7 px-2 text-[11px]"
                                                  disabled={busyId === ad.id}
                                                  onClick={() => removeAd(ad)}
                                                >
                                                  Delete
                                                </Button>
                                              </div>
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
                  {listLoading ? "Loading campaigns…" : "No campaigns match your filters."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Pagination meta={result?.meta} onPage={setPage} />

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
            <Button type="submit" className="w-full" disabled={creating}>
              {creating ? "Saving…" : "Save draft"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!budgetFor}
        onOpenChange={(v) => {
          if (!v) setBudgetFor(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Adjust daily budget</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            {budgetFor ? `${budgetFor.name} · current ${money(budgetFor.dailyBudget)}/day` : ""}
          </p>
          <form className="mt-4 space-y-3" onSubmit={saveBudget}>
            <div className="space-y-1">
              <Label>New daily budget (USD)</Label>
              <Input type="number" min="1" required value={budgetForm.amount} onChange={(e) => setBudgetForm({ ...budgetForm, amount: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Reason (optional)</Label>
              <Textarea
                className="min-h-[72px]"
                value={budgetForm.reason}
                onChange={(e) => setBudgetForm({ ...budgetForm, reason: e.target.value })}
                placeholder="Why should this budget change?"
              />
            </div>
            <Button type="submit" className="w-full" disabled={savingBudget}>
              {savingBudget ? "Saving…" : "Save budget"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!setDialog}
        onOpenChange={(v) => {
          if (!v) setSetDialog(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{setDialog?.mode === "edit" ? "Edit ad set" : "Add ad set"}</DialogTitle>
          <form className="mt-4 space-y-3" onSubmit={saveSet}>
            <div className="space-y-1">
              <Label>Name</Label>
              <Input required value={adSetForm.name} onChange={(e) => setAdSetForm({ ...adSetForm, name: e.target.value })} placeholder="Retargeting — 30d visitors" />
            </div>
            <div className="space-y-1">
              <Label>Targeting</Label>
              <Textarea
                className="min-h-[72px]"
                value={adSetForm.targeting}
                onChange={(e) => setAdSetForm({ ...adSetForm, targeting: e.target.value })}
                placeholder="Broad, lookalike 1%, interest stack"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Daily budget (USD)</Label>
                <Input type="number" min="0" value={adSetForm.dailyBudget} onChange={(e) => setAdSetForm({ ...adSetForm, dailyBudget: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Status</Label>
                <Select value={adSetForm.status} onValueChange={(v) => setAdSetForm({ ...adSetForm, status: v as AdSetStatus })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {adSetStatusOptions.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex gap-2">
              <Button type="submit" className="flex-1" disabled={savingSet}>
                {savingSet ? "Saving…" : setDialog?.mode === "edit" ? "Save changes" : "Create ad set"}
              </Button>
              {setDialog?.mode === "edit" && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingSet || busyId === setDialog.adSet.id}
                  onClick={() => removeSet(setDialog.adSet)}
                >
                  Delete
                </Button>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!adDialog}
        onOpenChange={(v) => {
          if (!v) setAdDialog(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{adDialog?.mode === "edit" ? "Edit ad" : "Add ad"}</DialogTitle>
          <form className="mt-4 space-y-3" onSubmit={saveAd}>
            <div className="space-y-1">
              <Label>Name</Label>
              <Input required value={adForm.name} onChange={(e) => setAdForm({ ...adForm, name: e.target.value })} placeholder="Serum Launch · primary" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Format</Label>
                <Select value={adForm.format} onValueChange={(v) => setAdForm({ ...adForm, format: v as AdFormat })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {adFormats.map((f) => (
                      <SelectItem key={f} value={f}>
                        {f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Status</Label>
                <Select value={adForm.status} onValueChange={(v) => setAdForm({ ...adForm, status: v as AdSetStatus })}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {adSetStatusOptions.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>Headline</Label>
              <Input value={adForm.headline} onChange={(e) => setAdForm({ ...adForm, headline: e.target.value })} placeholder="Glow in 14 days" />
            </div>
            <div className="space-y-1">
              <Label>Primary text</Label>
              <Textarea
                className="min-h-[72px]"
                value={adForm.primaryText}
                onChange={(e) => setAdForm({ ...adForm, primaryText: e.target.value })}
                placeholder="What should the ad say?"
              />
            </div>
            <div className="space-y-1">
              <Label>Destination URL</Label>
              <Input
                value={adForm.destinationUrl}
                onChange={(e) => setAdForm({ ...adForm, destinationUrl: e.target.value })}
                placeholder="https://example.com/landing"
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" className="flex-1" disabled={savingAd}>
                {savingAd ? "Saving…" : adDialog?.mode === "edit" ? "Save changes" : "Create ad"}
              </Button>
              {adDialog?.mode === "edit" && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingAd || busyId === adDialog.ad.id}
                  onClick={() => removeAd(adDialog.ad)}
                >
                  Delete
                </Button>
              )}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
