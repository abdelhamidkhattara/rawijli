"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { adminService, type DisputeWithContext, type PaymentStatusInfo, subscriptionService } from "@/services";
import { useDb } from "@/hooks/use-db";
import { money, when } from "@/lib/format";
import type { DisputeEventRecord, TransactionRecord } from "@/shared/types/domain";

export default function AdminDisputesPage() {
  const db = useDb();
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [resolveTarget, setResolveTarget] = useState<string | null>(null);
  const [resolution, setResolution] = useState("");
  const [escrow, setEscrow] = useState<"none" | "release" | "refund">("none");
  const [hydrated, setHydrated] = useState<DisputeWithContext[] | null>(null);
  const [txRows, setTxRows] = useState<TransactionRecord[]>([]);
  const [payInfo, setPayInfo] = useState<PaymentStatusInfo | null>(null);

  useEffect(() => {
    let alive = true;
    adminService
      .listDisputes({ status, q, perPage: 100 })
      .then((r) => {
        if (alive) setHydrated(r.items);
      })
      .catch(() => undefined);
    adminService
      .transactions({ perPage: 100 })
      .then((r) => {
        if (alive) setTxRows(r.items);
      })
      .catch(() => undefined);
    subscriptionService
      .paymentStatus()
      .then((p) => {
        if (alive) setPayInfo(p);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [db, status, q]);

  const sourceRows: Array<DisputeWithContext> = hydrated ?? db.disputes;

  const rows = sourceRows.filter((d) => {
    if (status !== "all" && d.status !== status) return false;
    const ct = db.contracts.find((c) => c.id === d.contractId);
    const hay = `${d.contractTitle ?? ct?.title ?? d.contractId} ${d.reason}`.toLowerCase();
    return hay.includes(q.toLowerCase());
  });

  function resolve(id: string, input?: { decision?: "resolved" | "escalated"; resolution?: string; escrow?: "none" | "release" | "refund" }) {
    setBusy(id);
    adminService
      .resolveDispute(id, input)
      .then(() => {
        toast.success(input?.decision === "escalated" ? "Escalated" : "Resolved");
        setResolveTarget(null);
        setResolution("");
        setEscrow("none");
      })
      .catch((err) => toast.error((err as Error).message))
      .finally(() => setBusy(null));
  }

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Escrow &amp; disputes</h1>

      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <p className="font-semibold">Sandbox escrow — simulated ledger entries only</p>
        <p className="mt-0.5">
          {payInfo?.label ??
            "Escrow holds, releases and refunds are processed by SandboxPaymentProvider simulation. Releasing or refunding below writes sandbox transaction rows and never moves real funds."}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-full sm:max-w-xs" placeholder="Search disputes" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="open">open</SelectItem>
            <SelectItem value="resolved">resolved</SelectItem>
            <SelectItem value="escalated">escalated</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {rows.map((d) => {
        const ct = db.contracts.find((c) => c.id === d.contractId);
        const events: DisputeEventRecord[] = d.events ?? [];
        const relatedTx = txRows.filter((t) => t.contractId === d.contractId);
        return (
          <Card key={d.id}>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle>{d.contractTitle ?? ct?.title ?? d.contractId}</CardTitle>
                <Badge variant={d.status === "resolved" ? "success" : d.status === "escalated" ? "warning" : "muted"}>{d.status}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">{d.reason}</p>
            </CardHeader>
            <CardContent className="space-y-3">
              {relatedTx.length > 0 && (
                <div className="rounded-md border p-2.5 text-xs">
                  <p className="mb-1.5 font-medium text-muted-foreground">Contract ledger (sandbox)</p>
                  <div className="space-y-1">
                    {relatedTx.map((t) => (
                      <div key={t.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {t.type.replace(/_/g, " ")} · <Badge variant="warning">Sandbox</Badge>
                        </span>
                        <span>
                          {money(t.amount, t.currency)} · {t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {events.length > 0 && (
                <div className="space-y-1.5 text-xs">
                  <p className="font-medium text-muted-foreground">Timeline</p>
                  {events.map((e) => (
                    <div key={e.id} className="rounded bg-muted/50 px-2.5 py-1.5">
                      <span className="font-medium capitalize">{e.status}</span> · {e.comment}
                      <span className="ml-2 text-muted-foreground">{when(e.createdAt)}</span>
                    </div>
                  ))}
                </div>
              )}

              {d.resolution && <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">Resolution: {d.resolution}</p>}
              {d.status !== "resolved" && (
                <div className="flex flex-wrap gap-2">
                  {d.status === "open" && (
                    <Button disabled={busy === d.id} onClick={() => resolve(d.id)}>
                      Mark resolved
                    </Button>
                  )}
                  {d.status === "open" && (
                    <Button
                      variant="outline"
                      disabled={busy === d.id}
                      onClick={() => resolve(d.id, { decision: "escalated" })}
                    >
                      Escalate
                    </Button>
                  )}
                  <Button variant="outline" disabled={busy === d.id} onClick={() => setResolveTarget(d.id)}>
                    Resolve with escrow…
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No disputes match these filters.</p>}

      <Dialog open={!!resolveTarget} onOpenChange={(open) => { if (!open) setResolveTarget(null); }}>
        <DialogContent>
          <DialogTitle>Resolve dispute &amp; escrow</DialogTitle>
          <form
            className="mt-3 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (resolveTarget) resolve(resolveTarget, { resolution: resolution || undefined, escrow });
            }}
          >
            <div className="space-y-1">
              <Label>Resolution note</Label>
              <Textarea value={resolution} onChange={(e) => setResolution(e.target.value)} placeholder="Explain the resolution for both parties…" />
            </div>
            <div className="space-y-1">
              <Label>Escrow action</Label>
              <Select value={escrow} onValueChange={(v) => setEscrow(v as "none" | "release" | "refund")}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No escrow action</SelectItem>
                  <SelectItem value="release">Release held escrow to freelancer</SelectItem>
                  <SelectItem value="refund">Refund held escrow to owner</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-amber-800">Sandbox mode: this records simulated escrow ledger entries only — no real funds are transferred.</p>
            <Button type="submit" className="w-full" disabled={busy === resolveTarget}>
              Confirm resolution
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
