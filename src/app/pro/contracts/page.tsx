"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { contractService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { money } from "@/lib/format";
import type { Contract, Paginated, TransactionRecord } from "@/shared/types/domain";

export default function FreelancerContractsPage() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user?.freelancerId ?? "";
  const [status, setStatus] = useState<Contract["status"] | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<Contract> | null>(null);
  const [loading, setLoading] = useState(true);
  const [txRows, setTxRows] = useState<TransactionRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const [disputeContract, setDisputeContract] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!fid) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await contractService
        .list({ status, q: debouncedQ, page, perPage: 6 })
        .then((res) => {
          if (alive) setResult(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [fid, status, debouncedQ, page, db]);

  useEffect(() => {
    if (!fid) return;
    let alive = true;
    contractService
      .transactions({ perPage: 100 })
      .then((res) => {
        if (alive) setTxRows(res.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [fid, db]);

  if (!user || user.role !== "freelancer") return null;

  const rows = result?.items ?? [];

  async function submitMilestone(id: string) {
    setBusy(id);
    try {
      await contractService.milestone(id, "submit");
      toast.success("Milestone submitted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submitDispute() {
    if (!disputeContract || reason.trim().length < 10) return;
    setBusy(`dispute-${disputeContract}`);
    try {
      await contractService.openDispute(disputeContract, reason.trim());
      toast.success("Dispute opened");
      setDisputeContract(null);
      setReason("");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Contracts &amp; milestones</h1>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-full sm:max-w-xs"
          placeholder="Search contracts"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as Contract["status"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="active">active</SelectItem>
            <SelectItem value="completed">completed</SelectItem>
            <SelectItem value="disputed">disputed</SelectItem>
            <SelectItem value="cancelled">cancelled</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading && rows.length === 0 && <p className="text-sm text-muted-foreground">Loading contracts…</p>}
      {rows.map((c) => {
        const ws = db.workspaces.find((w) => w.id === c.workspaceId);
        const msTotal = Math.round(c.milestones.reduce((s, m) => s + m.amount, 0) * 100) / 100;
        const balanced = Math.abs(msTotal - c.amount) < 0.01;
        const contractTx = txRows.filter((t) => t.contractId === c.id);
        return (
          <Card key={c.id}>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <div>
                <CardTitle>{c.title}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  {ws?.name ?? "Client workspace"} · {money(c.amount)} · {c.status}
                </p>
              </div>
              {c.status === "active" && (
                <Button size="sm" variant="outline" onClick={() => setDisputeContract(c.id)}>
                  Open dispute
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  Milestones total {money(msTotal)} of {money(c.amount)}
                </span>
                <Badge variant={balanced ? "success" : "destructive"}>{balanced ? "balanced" : "mismatch"}</Badge>
              </div>
              <div className="space-y-2">
                {c.milestones.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                    <div>
                      <p className="font-medium">{m.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {money(m.amount)} · {m.status}
                        {m.dueDate ? ` · due ${m.dueDate}` : ""}
                      </p>
                    </div>
                    {m.status === "pending" && (
                      <Button size="sm" variant="outline" disabled={c.status !== "active" || busy === m.id} onClick={() => submitMilestone(m.id)}>
                        {busy === m.id ? "Submitting…" : "Submit"}
                      </Button>
                    )}
                    {m.status !== "pending" && <Badge variant={m.status === "paid" ? "success" : "muted"}>{m.status}</Badge>}
                  </div>
                ))}
              </div>
              {contractTx.length > 0 && (
                <div className="space-y-1.5 rounded-lg bg-muted/40 p-3">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Escrow &amp; fee transactions</p>
                  {contractTx.slice(0, 6).map((t) => (
                    <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="capitalize">{t.type.replace(/_/g, " ")}</span>
                      <span className="flex items-center gap-2">
                        <Badge variant={t.status === "released" || t.status === "completed" ? "success" : "muted"}>{t.status}</Badge>
                        <span className="font-medium">{money(t.amount, t.currency)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
      {!loading && rows.length === 0 && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">No contracts yet. Apply to a brief to get hired.</p>
          <Button size="sm" variant="outline" asChild>
            <Link href="/pro/jobs">Browse open briefs</Link>
          </Button>
        </div>
      )}

      <Pagination meta={result?.meta} onPage={setPage} />

      <Dialog open={!!disputeContract} onOpenChange={(open) => { if (!open) setDisputeContract(null); }}>
        <DialogContent>
          <DialogTitle>Open a dispute</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">Explain the problem. Rawijli admin will review the escrow and both parties.</p>
          <Textarea className="mt-3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Describe what went wrong…" />
          <Button
            className="mt-3 w-full"
            disabled={reason.trim().length < 10 || busy?.startsWith("dispute-")}
            onClick={submitDispute}
          >
            Submit dispute
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
