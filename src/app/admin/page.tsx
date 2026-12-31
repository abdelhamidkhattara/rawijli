"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/patterns";
import { Building2, Sparkles, Users, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { adminService, refreshState, subscriptionService, type PaymentStatusInfo } from "@/services";
import { useDb } from "@/hooks/use-db";
import { money, when } from "@/lib/format";
import type { AuditLogRecord, Subscription, TransactionRecord } from "@/shared/types/domain";

function SubRow({ s, workspaceName }: { s: Subscription; workspaceName: string }) {
  const [plan, setPlan] = useState<"starter" | "growth" | "scale">(s.plan);
  const [status, setStatus] = useState(s.status);
  const [busy, setBusy] = useState(false);
  const dirty = plan !== s.plan || status !== s.status;

  async function save() {
    setBusy(true);
    try {
      await adminService.updateSubscription(s.id, { plan, status: status as "trialing" | "active" | "cancelled" });
      toast.success("Subscription updated");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await adminService.cancelSubscription(s.id);
      toast.success("Subscription cancelled");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-xs">
      <div className="space-y-0.5">
        <p className="font-medium text-sm">{workspaceName}</p>
        <p className="text-muted-foreground">
          {money(s.amount ?? 0)}/mo · {s.currentPeriodEndsAt ? `period ends ${when(s.currentPeriodEndsAt)}` : "no period end set"}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={`Plan for ${workspaceName}`}
          value={plan}
          onChange={(e) => setPlan(e.target.value as typeof plan)}
          className="h-8 rounded-md border bg-card px-2 text-xs"
        >
          <option value="starter">starter</option>
          <option value="growth">growth</option>
          <option value="scale">scale</option>
        </select>
        <select
          aria-label={`Status for ${workspaceName}`}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="h-8 rounded-md border bg-card px-2 text-xs"
        >
          <option value="trialing">trialing</option>
          <option value="active">active</option>
          <option value="cancelled">cancelled</option>
        </select>
        <Badge variant={s.status === "active" ? "success" : s.status === "trialing" ? "warning" : "muted"}>{s.status}</Badge>
        <Button size="sm" variant="outline" disabled={!dirty || busy} onClick={save}>
          Save
        </Button>
        {s.status !== "cancelled" && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}

export default function AdminHomePage() {
  const db = useDb();
  const snap = adminService.snapshot();
  const [txRows, setTxRows] = useState<TransactionRecord[]>([]);
  const [auditRows, setAuditRows] = useState<AuditLogRecord[]>([]);
  const [txType, setTxType] = useState("all");
  const [txStatus, setTxStatus] = useState("all");
  const [payInfo, setPayInfo] = useState<PaymentStatusInfo | null>(null);
  const [expiringBusy, setExpiringBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    adminService.transactions({ type: txType, status: txStatus, perPage: 10 }).then((r) => { if (alive) setTxRows(r.items); }).catch(() => undefined);
    adminService.auditLogs({ perPage: 8 }).then((r) => { if (alive) setAuditRows(r.items); }).catch(() => undefined);
    subscriptionService.paymentStatus().then((p) => { if (alive) setPayInfo(p); }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [db, txType, txStatus]);

  const subscriptions = (db.subscriptions ?? []) as Subscription[];
  const subCounts = {
    trialing: subscriptions.filter((s) => s.status === "trialing").length,
    active: subscriptions.filter((s) => s.status === "active").length,
    cancelled: subscriptions.filter((s) => s.status === "cancelled").length,
  };
  const openDisputes = db.disputes.filter((d) => d.status === "open" || d.status === "escalated").length;
  const pendingVetting = db.freelancers.filter((f) => f.vetting === "pending").length;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Platform health</h1>
        <Button
          variant="outline"
          onClick={() => refreshState().then(() => toast.success("Data refreshed")).catch((err) => toast.error((err as Error).message))}
        >
          Refresh data
        </Button>
      </div>

      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-5 py-4 text-xs text-amber-950 dark:text-amber-200">
        <p className="font-semibold">{payInfo?.isSandbox === false ? "Payment provider not active" : "Sandbox payment mode — no real payment or escrow system is active"}</p>
        <p className="mt-0.5">
          {payInfo?.label ??
            "Payment provider is SandboxPaymentProvider. Escrow holds, releases, refunds and subscription activations recorded below are simulated ledger records — no real money is charged, held or transferred."}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Users" value={snap.users.length} icon={Users} />
        <StatCard label="Workspaces" value={snap.workspaces.length} icon={Building2} />
        <StatCard label="Marketplace GMV" value={money(snap.gmv)} icon={Wallet} />
        <StatCard label="AI credits used" value={snap.aiUsed} icon={Sparkles} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground shadow-xs">Trialing subscriptions: <span className="font-bold text-foreground">{subCounts.trialing}</span></div>
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground shadow-xs">Active subscriptions: <span className="font-bold text-foreground">{subCounts.active}</span></div>
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground shadow-xs">Open / escalated disputes: <span className="font-bold text-foreground">{openDisputes}</span></div>
        <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground shadow-xs">Pending vetting profiles: <span className="font-bold text-foreground">{pendingVetting}</span></div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2">
            <CardTitle>Subscriptions</CardTitle>
            <Button
              size="sm"
              variant="outline"
              disabled={expiringBusy}
              onClick={() => {
                setExpiringBusy(true);
                adminService
                  .expireTrials()
                  .then((r) => {
                    toast.success(r.skipped ? "Trial expiry job already running" : `Expired ${r.expired} due trial(s)`);
                    return refreshState();
                  })
                  .catch((err) => toast.error((err as Error).message))
                  .finally(() => setExpiringBusy(false));
              }}
            >
              {expiringBusy ? "Running…" : "Run trial expiry job"}
            </Button>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {subscriptions.map((s) => {
              const w = db.workspaces.find((x) => x.id === s.workspaceId);
              return <SubRow key={`${s.id}:${s.status}:${s.plan}`} s={s} workspaceName={w?.name ?? s.workspaceId} />;
            })}
            {subscriptions.length === 0 && <p className="text-muted-foreground">No subscriptions recorded yet.</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="space-y-2">
            <CardTitle>Escrow &amp; fee transactions</CardTitle>
            <div className="flex flex-wrap gap-2">
              <Select value={txType} onValueChange={setTxType}>
                <SelectTrigger className="h-8 w-40 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  <SelectItem value="escrow_hold">escrow_hold</SelectItem>
                  <SelectItem value="escrow_release">escrow_release</SelectItem>
                  <SelectItem value="marketplace_fee">marketplace_fee</SelectItem>
                  <SelectItem value="refund">refund</SelectItem>
                  <SelectItem value="subscription">subscription</SelectItem>
                </SelectContent>
              </Select>
              <Select value={txStatus} onValueChange={setTxStatus}>
                <SelectTrigger className="h-8 w-36 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="held">held</SelectItem>
                  <SelectItem value="released">released</SelectItem>
                  <SelectItem value="completed">completed</SelectItem>
                  <SelectItem value="refunded">refunded</SelectItem>
                  <SelectItem value="pending">pending</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {txRows.length === 0 && <p className="text-muted-foreground">No transactions recorded yet.</p>}
            {txRows.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <div className="space-y-0.5">
                  <span className="capitalize font-medium">{t.type.replace(/_/g, " ")}</span>
                  <p className="font-mono text-[11px] text-muted-foreground break-all">{t.providerReference ?? "no reference"}</p>
                </div>
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant="warning">Sandbox</Badge>
                  <Badge variant={t.status === "released" || t.status === "completed" ? "success" : "muted"}>{t.status}</Badge>
                  <span>{money(t.amount, t.currency)}</span>
                  <span className="text-muted-foreground">{when(t.createdAt)}</span>
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent audit trail</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {auditRows.length === 0 && <p className="text-sm text-muted-foreground">No audit records yet — actions on profiles, proposals, contracts, milestones, deliverables and grants will appear here.</p>}
          {auditRows.map((a) => (
            <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-xs last:border-0">
              <div className="space-y-0.5">
                <p className="font-medium">{a.summary || a.action}</p>
                <p className="text-muted-foreground">
                  {a.action} · {a.actorRole ?? "system"}
                </p>
              </div>
              <span className="text-muted-foreground">{when(a.createdAt)}</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
