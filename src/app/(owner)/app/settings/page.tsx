"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input, Label } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import {
  aiCreditService,
  analyticsService,
  subscriptionService,
  workspaceService,
  type PaymentStatusInfo,
  type WorkspaceBundle,
} from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, when } from "@/lib/format";
import type { AiCreditTransaction, Plan } from "@/shared/types/domain";

const PLAN_OPTIONS: Array<{ value: Plan; label: string; price: number }> = [
  { value: "starter", label: "Starter", price: 49 },
  { value: "growth", label: "Growth", price: 149 },
  { value: "scale", label: "Scale", price: 399 },
];

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

export default function SettingsPage() {
  const { user, refresh } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [bundle, setBundle] = useState<WorkspaceBundle | null>(null);
  const [wsForm, setWsForm] = useState({ name: "", industry: "", timezone: "", currency: "USD" });
  const [savingWs, setSavingWs] = useState(false);

  const [accountForm, setAccountForm] = useState(() => ({
    name: user?.name ?? "",
    title: user?.title ?? "",
    company: user?.company ?? "",
    avatar: user?.avatar ?? "",
  }));
  const [savingAccount, setSavingAccount] = useState(false);

  const [repFrom, setRepFrom] = useState(daysAgo(13));
  const [repTo, setRepTo] = useState(daysAgo(0));
  const [reportFormat, setReportFormat] = useState<"pdf" | "csv">("pdf");
  const [reportBusy, setReportBusy] = useState(false);

  const [selectedPlan, setSelectedPlan] = useState<Plan>("starter");
  const [planBusy, setPlanBusy] = useState(false);
  const [payInfo, setPayInfo] = useState<PaymentStatusInfo | null>(null);
  const [creditRows, setCreditRows] = useState<AiCreditTransaction[]>([]);

  useEffect(() => {
    let alive = true;
    subscriptionService
      .paymentStatus()
      .then((p) => {
        if (alive) setPayInfo(p);
      })
      .catch(() => undefined);
    aiCreditService
      .get({ perPage: 5 })
      .then((r) => {
        if (alive) setCreditRows(r.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [db]);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    workspaceService
      .get(ws)
      .then((b) => {
        if (!alive) return;
        setBundle(b);
        setWsForm({
          name: b.workspace.name,
          industry: b.workspace.industry ?? "",
          timezone: b.workspace.timezone ?? "",
          currency: b.workspace.currency,
        });
      })
      .catch((err) => {
        if (!alive) return;
        const w = db.workspaces.find((x) => x.id === ws) ?? null;
        const s = (db.subscriptions ?? []).find((x) => x.workspaceId === ws) ?? null;
        setBundle(w ? { workspace: w, subscription: s } : null);
        if (w) {
          setWsForm({
            name: w.name,
            industry: w.industry ?? "",
            timezone: w.timezone ?? "",
            currency: w.currency,
          });
        }
        toast.error((err as Error).message);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws]);

  if (!user || !ws) return null;

  const reports = (db.reports ?? [])
    .filter((r) => r.workspaceId === ws)
    .slice()
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const plan = bundle?.subscription?.plan ?? user.plan ?? "starter";
  const subscriptionStatus = bundle?.subscription?.status ?? null;
  const subAmount = bundle?.subscription?.amount ?? PLAN_OPTIONS.find((o) => o.value === plan)?.price ?? 0;
  const periodEnd = bundle?.subscription?.currentPeriodEndsAt ?? null;
  const currentPlanChoice = (selectedPlan || plan) as Plan;

  async function saveWorkspace(e: React.FormEvent) {
    e.preventDefault();
    const name = wsForm.name.trim();
    const currency = wsForm.currency.trim().toUpperCase();
    if (!name) {
      toast.error("Workspace name is required.");
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      toast.error("Currency must be a 3-letter code (e.g. USD).");
      return;
    }
    setSavingWs(true);
    try {
      const updated = await workspaceService.update(ws, {
        name,
        industry: wsForm.industry.trim() || null,
        timezone: wsForm.timezone.trim() || null,
        currency,
      });
      setWsForm({
        name: updated.name,
        industry: updated.industry ?? "",
        timezone: updated.timezone ?? "",
        currency: updated.currency,
      });
      setBundle((b) => (b ? { ...b, workspace: updated } : { workspace: updated, subscription: null }));
      toast.success("Workspace updated");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingWs(false);
    }
  }

  async function saveAccount(e: React.FormEvent) {
    e.preventDefault();
    const name = accountForm.name.trim();
    const avatar = accountForm.avatar.trim();
    if (!name) {
      toast.error("Name is required.");
      return;
    }
    if (avatar && !avatar.startsWith("/") && !/^https?:\/\//i.test(avatar)) {
      toast.error("Avatar must be empty, a /path, or an http(s) URL.");
      return;
    }
    setSavingAccount(true);
    try {
      await workspaceService.updateAccount({
        name,
        title: accountForm.title.trim() || null,
        company: accountForm.company.trim() || null,
        avatar: avatar || null,
      });
      await refresh();
      toast.success("Account updated");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSavingAccount(false);
    }
  }

  async function applyPlan() {
    setPlanBusy(true);
    try {
      const res = await subscriptionService.checkout(ws, currentPlanChoice);
      setBundle((b) => {
        const w = b?.workspace ?? db.workspaces.find((x) => x.id === ws) ?? null;
        return w ? { workspace: w, subscription: res.subscription } : b;
      });
      setPayInfo(res.billing);
      await refresh();
      toast.success("Plan updated (sandbox billing — no real charge)");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setPlanBusy(false);
    }
  }

  async function generateReport(e: React.FormEvent) {
    e.preventDefault();
    if (!repFrom || !repTo) {
      toast.error("Pick a date range.");
      return;
    }
    setReportBusy(true);
    try {
      await analyticsService.createReport(ws, repFrom, repTo, reportFormat);
      toast.success("Report generated");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setReportBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Workspace settings</h1>
        <p className="text-sm text-muted-foreground">Manage workspace details, your account and analytics reports.</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Workspace</CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={saveWorkspace}>
              <div className="space-y-1">
                <Label htmlFor="ws-name">Name</Label>
                <Input id="ws-name" required value={wsForm.name} onChange={(e) => setWsForm({ ...wsForm, name: e.target.value })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="ws-industry">Industry</Label>
                  <Input
                    id="ws-industry"
                    value={wsForm.industry}
                    onChange={(e) => setWsForm({ ...wsForm, industry: e.target.value })}
                    placeholder="Beauty & skincare"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ws-timezone">Timezone</Label>
                  <Input
                    id="ws-timezone"
                    value={wsForm.timezone}
                    onChange={(e) => setWsForm({ ...wsForm, timezone: e.target.value })}
                    placeholder="Asia/Dubai"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="ws-currency">Currency (3-letter code)</Label>
                <Input
                  id="ws-currency"
                  maxLength={3}
                  value={wsForm.currency}
                  onChange={(e) => setWsForm({ ...wsForm, currency: e.target.value.toUpperCase() })}
                  placeholder="USD"
                />
              </div>
              <Button type="submit" disabled={savingWs}>
                {savingWs ? "Saving…" : "Save workspace"}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Your account</CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={saveAccount}>
              <div className="space-y-1">
                <Label htmlFor="acct-name">Name</Label>
                <Input id="acct-name" required value={accountForm.name} onChange={(e) => setAccountForm({ ...accountForm, name: e.target.value })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="acct-title">Title</Label>
                  <Input
                    id="acct-title"
                    value={accountForm.title}
                    onChange={(e) => setAccountForm({ ...accountForm, title: e.target.value })}
                    placeholder="Founder"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="acct-company">Company</Label>
                  <Input
                    id="acct-company"
                    value={accountForm.company}
                    onChange={(e) => setAccountForm({ ...accountForm, company: e.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="acct-avatar">Avatar URL or path</Label>
                <Input
                  id="acct-avatar"
                  value={accountForm.avatar}
                  onChange={(e) => setAccountForm({ ...accountForm, avatar: e.target.value })}
                  placeholder="https://… or /uploads/avatar.png"
                />
              </div>
              <Button type="submit" disabled={savingAccount}>
                {savingAccount ? "Saving…" : "Save account"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Plan &amp; usage</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="accent">{plan}</Badge>
            {subscriptionStatus && (
              <Badge variant={subscriptionStatus === "active" ? "success" : subscriptionStatus === "trialing" ? "warning" : "muted"}>
                {subscriptionStatus}
              </Badge>
            )}
            {subAmount > 0 && <span className="text-xs text-muted-foreground">{money(subAmount)}/mo</span>}
          </div>
          {periodEnd && (
            <p className="text-xs text-muted-foreground">
              {subscriptionStatus === "trialing" ? "Trial ends" : "Current period ends"}: {when(periodEnd)}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            AI credits:{" "}
            <span className="font-medium text-foreground">
              {user.aiCreditsUsed}/{user.aiCreditsLimit}
            </span>{" "}
            used
          </p>

          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <p className="font-semibold">{payInfo?.isSandbox === false ? "Payment provider status" : "Sandbox billing (simulated — no real charges)"}</p>
            <p className="mt-0.5">{payInfo?.label ?? "Sandbox payments — simulated subscription and plan records. No real payment provider or escrow system is active."}</p>
          </div>

          <div className="flex flex-wrap items-end gap-2 pt-1">
            <div className="space-y-1">
              <Label>Plan</Label>
              <Select value={currentPlanChoice} onValueChange={(v) => setSelectedPlan(v as Plan)}>
                <SelectTrigger className="w-52" aria-label="Select plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLAN_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label} — ${o.price}/mo
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button variant="outline" disabled={planBusy || currentPlanChoice === plan} onClick={applyPlan}>
              {planBusy ? "Updating…" : "Update plan (sandbox)"}
            </Button>
          </div>

          {creditRows.length > 0 && (
            <div className="space-y-1.5 border-t pt-3">
              <p className="text-xs font-medium text-muted-foreground">Recent AI credit transactions</p>
              {creditRows.map((tx) => (
                <div key={tx.id} className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">
                    {tx.reason} · {tx.type}
                  </span>
                  <span className="font-medium">
                    {tx.delta > 0 ? `+${tx.delta}` : tx.delta} · {tx.usedAfter}/{tx.limitAfter}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Analytics reports</CardTitle>
          <p className="text-sm text-muted-foreground">Generate a CSV or PDF export for any date range.</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <form className="flex flex-wrap items-end gap-2" onSubmit={generateReport}>
            <div className="space-y-1">
              <Label htmlFor="rep-from">From</Label>
              <Input id="rep-from" type="date" className="w-40" value={repFrom} onChange={(e) => setRepFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rep-to">To</Label>
              <Input id="rep-to" type="date" className="w-40" value={repTo} onChange={(e) => setRepTo(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Format</Label>
              <Select value={reportFormat} onValueChange={(v) => setReportFormat(v as "pdf" | "csv")}>
                <SelectTrigger className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pdf">PDF</SelectItem>
                  <SelectItem value="csv">CSV</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={reportBusy}>
              {reportBusy ? "Generating…" : "Generate report"}
            </Button>
          </form>

          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full text-left text-sm">
              <thead className="border-b bg-muted/60 text-xs uppercase text-muted-foreground">
                <tr>
                  {["Range", "Format", "Status", "Created", ""].map((h) => (
                    <th key={h} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => {
                  const format = r.payload?.format ?? "csv";
                  return (
                    <tr key={r.id} className="border-b last:border-0">
                      <td className="px-3 py-2">
                        {r.dateFrom} → {r.dateTo}
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={format === "pdf" ? "accent" : "muted"}>{format.toUpperCase()}</Badge>
                      </td>
                      <td className="px-3 py-2">
                        <Badge variant={r.status === "ready" ? "success" : r.status === "failed" ? "destructive" : "warning"}>{r.status}</Badge>
                      </td>
                      <td className="px-3 py-2">{when(r.createdAt)}</td>
                      <td className="px-3 py-2 text-right">
                        {r.status === "ready" && (
                          <Button size="sm" variant="outline" asChild>
                            <a href={analyticsService.downloadUrl(r.id)} target="_blank" rel="noreferrer">
                              Download
                            </a>
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {reports.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-sm text-muted-foreground">
                      No reports yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
