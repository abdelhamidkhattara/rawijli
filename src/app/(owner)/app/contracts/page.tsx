"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { contractService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { money } from "@/lib/format";
import type { Contract, Paginated, TransactionRecord } from "@/shared/types/domain";

type Row = { title: string; amount: string };

function sumRows(rows: Row[]) {
  return Math.round(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100;
}

export default function OwnerContractsPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";
  const [status, setStatus] = useState<Contract["status"] | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<Contract> | null>(null);
  const [loading, setLoading] = useState(true);
  const [txRows, setTxRows] = useState<TransactionRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const [newOpen, setNewOpen] = useState(false);
  const [newForm, setNewForm] = useState({ freelancerId: "", title: "", amount: "1500" });
  const [newMs, setNewMs] = useState<Row[]>([
    { title: "Kickoff", amount: "450" },
    { title: "Delivery", amount: "1050" },
  ]);

  const [replanFor, setReplanFor] = useState<Contract | null>(null);
  const [replanRows, setReplanRows] = useState<Row[]>([]);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await contractService
        .list({ workspaceId: ws, status, q: debouncedQ, page, perPage: 6 })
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
  }, [ws, status, debouncedQ, page, db]);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    contractService
      .transactions({ workspaceId: ws, perPage: 100 })
      .then((res) => {
        if (alive) setTxRows(res.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [ws, db]);

  if (!user || !ws) return null;

  const approvedFreelancers = db.freelancers.filter((f) => f.vetting === "approved");
  const selectedFree = newForm.freelancerId || approvedFreelancers[0]?.id || "";
  const rows = result?.items ?? [];

  async function actMilestone(id: string, action: "approve" | "pay") {
    setBusy(`${action}-${id}`);
    try {
      await contractService.milestone(id, action);
      toast.success(action === "approve" ? "Milestone approved" : "Milestone paid");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submitNew(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(newForm.amount);
    const milestones = newMs.map((m) => ({ title: m.title.trim(), amount: Number(m.amount) }));
    if (!selectedFree || !newForm.title.trim()) {
      toast.error("Pick a freelancer and enter a contract title.");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Contract amount must be greater than 0.");
      return;
    }
    if (milestones.some((m) => !m.title || !Number.isFinite(m.amount) || m.amount <= 0)) {
      toast.error("Each milestone needs a title and a positive amount.");
      return;
    }
    if (Math.round(sumRows(newMs) * 100) !== Math.round(amount * 100)) {
      toast.error("Milestone amounts must add up to the contract amount.");
      return;
    }
    setBusy("create-contract");
    try {
      await contractService.create({
        workspaceId: ws,
        freelancerId: selectedFree,
        title: newForm.title.trim(),
        amount,
        milestones,
      });
      toast.success("Contract created");
      setNewOpen(false);
      setNewForm({ freelancerId: "", title: "", amount: "1500" });
      setNewMs([
        { title: "Kickoff", amount: "450" },
        { title: "Delivery", amount: "1050" },
      ]);
      setPage(1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submitReplan(e: React.FormEvent) {
    e.preventDefault();
    if (!replanFor) return;
    const amount = replanFor.amount;
    const milestones = replanRows.map((m) => ({ title: m.title.trim(), amount: Number(m.amount) }));
    if (milestones.some((m) => !m.title || !Number.isFinite(m.amount) || m.amount <= 0)) {
      toast.error("Each milestone needs a title and a positive amount.");
      return;
    }
    if (Math.round(sumRows(replanRows) * 100) !== Math.round(amount * 100)) {
      toast.error("Milestone amounts must add up to the contract amount.");
      return;
    }
    setBusy(`replan-${replanFor.id}`);
    try {
      await contractService.replaceMilestones(replanFor.id, milestones);
      toast.success("Milestones updated");
      setReplanFor(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Contracts &amp; milestones</h1>
          <p className="text-sm text-muted-foreground">Review submitted milestones, approve and release escrow payments.</p>
        </div>
        <Button onClick={() => setNewOpen(true)}>
          <Plus className="h-4 w-4" /> New contract
        </Button>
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
      {!loading && rows.length === 0 && <p className="text-sm text-muted-foreground">No contracts match these filters.</p>}

      {rows.map((c) => {
        const fl = db.freelancers.find((f) => f.id === c.freelancerId);
        const msTotal = Math.round(c.milestones.reduce((s, m) => s + m.amount, 0) * 100) / 100;
        const balanced = Math.abs(msTotal - c.amount) < 0.01;
        const allPending = c.milestones.every((m) => m.status === "pending");
        const contractTx = txRows.filter((t) => t.contractId === c.id);
        return (
          <Card key={c.id}>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle>{c.title}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  {fl?.name ?? "Freelancer"} · {money(c.amount)} · started {c.startedAt.slice(0, 10)}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={c.status === "active" ? "success" : c.status === "disputed" ? "warning" : "muted"}>{c.status}</Badge>
                {c.status === "active" && allPending && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReplanFor(c);
                      setReplanRows(c.milestones.map((m) => ({ title: m.title, amount: String(m.amount) })));
                    }}
                  >
                    Edit milestones
                  </Button>
                )}
              </div>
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
                        {money(m.amount)}
                        {m.dueDate ? ` · due ${m.dueDate}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={m.status === "paid" ? "success" : m.status === "submitted" ? "warning" : "muted"}>{m.status}</Badge>
                      {c.status === "active" && m.status === "submitted" && (
                        <Button size="sm" variant="outline" disabled={busy === `approve-${m.id}`} onClick={() => actMilestone(m.id, "approve")}>
                          Approve milestone
                        </Button>
                      )}
                      {c.status === "active" && (m.status === "submitted" || m.status === "approved") && (
                        <Button size="sm" disabled={busy === `pay-${m.id}`} onClick={() => actMilestone(m.id, "pay")}>
                          {busy === `pay-${m.id}` ? "Paying…" : "Pay milestone"}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {contractTx.length > 0 && (
                <div className="space-y-1.5 rounded-lg bg-muted/40 p-3">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Transactions</p>
                  {contractTx.map((t) => (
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

      <Pagination meta={result?.meta} onPage={setPage} />

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogTitle>New contract</DialogTitle>
          <form className="mt-3 space-y-3" onSubmit={submitNew}>
            <div className="space-y-1">
              <Label>Freelancer</Label>
              <Select value={selectedFree} onValueChange={(v) => setNewForm({ ...newForm, freelancerId: v })}>
                <SelectTrigger>
                  <SelectValue placeholder="Pick a freelancer" />
                </SelectTrigger>
                <SelectContent>
                  {approvedFreelancers.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Title</Label>
              <Input required value={newForm.title} onChange={(e) => setNewForm({ ...newForm, title: e.target.value })} placeholder="Contract title" />
            </div>
            <div className="space-y-1">
              <Label>Contract amount (USD)</Label>
              <Input type="number" min="1" value={newForm.amount} onChange={(e) => setNewForm({ ...newForm, amount: e.target.value })} />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>Milestones</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const total = Number(newForm.amount) || 0;
                    const first = Math.round(total * 30) / 100;
                    const second = Math.round((total - first) * 100) / 100;
                    setNewMs([
                      { title: "Kickoff", amount: String(first) },
                      { title: "Delivery", amount: String(second) },
                    ]);
                  }}
                >
                  Split 30/70
                </Button>
              </div>
              {newMs.map((row, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    placeholder="Milestone title"
                    value={row.title}
                    onChange={(e) => setNewMs(newMs.map((r, i) => (i === idx ? { ...r, title: e.target.value } : r)))}
                  />
                  <Input
                    className="w-28"
                    type="number"
                    min="1"
                    placeholder="Amount"
                    value={row.amount}
                    onChange={(e) => setNewMs(newMs.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={newMs.length <= 1}
                    aria-label="Remove milestone row"
                    onClick={() => setNewMs(newMs.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <div className="flex items-center justify-between">
                <Button type="button" size="sm" variant="outline" onClick={() => setNewMs([...newMs, { title: "", amount: "0" }])}>
                  Add milestone
                </Button>
                <span className="text-xs text-muted-foreground">
                  Total ${sumRows(newMs).toFixed(2)} of ${(Number(newForm.amount) || 0).toFixed(2)}
                </span>
              </div>
            </div>
            <Button className="w-full" type="submit" disabled={busy === "create-contract"}>
              {busy === "create-contract" ? "Creating…" : "Create contract"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!replanFor} onOpenChange={(open) => { if (!open) setReplanFor(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogTitle>Edit milestones</DialogTitle>
          {replanFor && (
            <form className="mt-3 space-y-3" onSubmit={submitReplan}>
              <p className="text-sm text-muted-foreground">Contract amount: {money(replanFor.amount)}. Milestone amounts must sum to this value.</p>
              {replanRows.map((row, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Input
                    value={row.title}
                    onChange={(e) => setReplanRows(replanRows.map((r, i) => (i === idx ? { ...r, title: e.target.value } : r)))}
                  />
                  <Input
                    className="w-28"
                    type="number"
                    min="1"
                    value={row.amount}
                    onChange={(e) => setReplanRows(replanRows.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={replanRows.length <= 1}
                    aria-label="Remove milestone row"
                    onClick={() => setReplanRows(replanRows.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <div className="flex items-center justify-between">
                <Button type="button" size="sm" variant="outline" onClick={() => setReplanRows([...replanRows, { title: "", amount: "0" }])}>
                  Add milestone
                </Button>
                <span className="text-xs text-muted-foreground">
                  Total ${sumRows(replanRows).toFixed(2)} of ${replanFor.amount.toFixed(2)}
                </span>
              </div>
              <Button className="w-full" type="submit" disabled={busy === `replan-${replanFor.id}`}>
                Save milestones
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
