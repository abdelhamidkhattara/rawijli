"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { adminService, aiCreditService } from "@/services";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";
import type { AiCreditTransaction, User } from "@/shared/types/domain";

function UserRow({ u }: { u: User }) {
  const [status, setStatus] = useState(u.status);
  const [plan, setPlan] = useState(u.plan ?? "starter");
  const [limit, setLimit] = useState(String(u.aiCreditsLimit));
  const [used, setUsed] = useState(String(u.aiCreditsUsed));
  const dirty =
    status !== u.status || plan !== (u.plan ?? "starter") || Number(limit) !== u.aiCreditsLimit || Number(used) !== u.aiCreditsUsed;
  const [saving, setSaving] = useState(false);

  function save() {
    setSaving(true);
    adminService
      .updateUser(u.id, {
        status,
        plan: u.role === "owner" ? (plan as "starter" | "growth" | "scale") : undefined,
        aiCreditsLimit: Number(limit),
        aiCreditsUsed: Number(used),
      })
      .then(() => toast.success("User updated"))
      .catch((err) => toast.error((err as Error).message))
      .finally(() => setSaving(false));
  }

  return (
    <tr className="border-b">
      <td className="px-3 py-2 align-top">
        {u.name}
        <div className="text-xs text-muted-foreground">{u.email}</div>
      </td>
      <td className="px-3 py-2 align-top">{u.role}</td>
      <td className="px-3 py-2 align-top">
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="h-9 rounded-md border bg-card px-2 text-sm">
          <option value="active">active</option>
          <option value="pending">pending</option>
          <option value="suspended">suspended</option>
        </select>
      </td>
      <td className="px-3 py-2 align-top">
        {u.role === "owner" ? (
          <select value={plan} onChange={(e) => setPlan(e.target.value as "starter" | "growth" | "scale")} className="h-9 rounded-md border bg-card px-2 text-sm">
            <option value="starter">starter</option>
            <option value="growth">growth</option>
            <option value="scale">scale</option>
          </select>
        ) : (
          <span className="text-sm text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-3 py-2 align-top">
        <div className="flex items-center gap-1">
          <input aria-label={`AI credits used for ${u.name}`} value={used} onChange={(e) => setUsed(e.target.value)} className="h-9 w-16 rounded-md border bg-card px-2 text-sm" />
          <span className="text-muted-foreground">/</span>
          <input aria-label={`AI credits limit for ${u.name}`} value={limit} onChange={(e) => setLimit(e.target.value)} className="h-9 w-16 rounded-md border bg-card px-2 text-sm" />
        </div>
      </td>
      <td className="px-3 py-2 align-top">
        <div className="flex gap-1">
          <Button size="sm" variant="outline" disabled={!dirty || saving} onClick={save}>
            Save
          </Button>
          {status !== "suspended" ? (
            <Button size="sm" variant="ghost" onClick={() => setStatus("suspended")}>
              Suspend
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setStatus("active")}>
              Restore
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}

export default function AdminUsersPage() {
  const db = useDb();
  const [q, setQ] = useState("");
  const [ledger, setLedger] = useState<AiCreditTransaction[]>([]);
  const [resetBusy, setResetBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    aiCreditService
      .get({ perPage: 15 })
      .then((res) => {
        if (alive) setLedger(res.items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [db]);

  const allUsers = db.users as unknown as User[];
  const users = allUsers.filter((u) => `${u.name} ${u.email} ${u.role}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Users</h1>
        <Button
          size="sm"
          variant="outline"
          disabled={resetBusy}
          onClick={() => {
            if (!window.confirm("Reset monthly AI credits to zero for all users with usage?")) return;
            setResetBusy(true);
            aiCreditService
              .resetMonthly()
              .then((r) => toast.success(`Monthly AI credits reset (${r.reset} users)`))
              .catch((err) => toast.error((err as Error).message))
              .finally(() => setResetBusy(false));
          }}
        >
          {resetBusy ? "Resetting…" : "Run monthly AI credit reset"}
        </Button>
      </div>
      <Input className="max-w-xs" placeholder="Search users" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted text-left text-xs uppercase">
            <tr>
              {["Name", "Role", "Status", "Plan", "AI used / limit", ""].map((h) => (
                <th key={h} className="px-3 py-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <UserRow key={u.id + ":" + u.status + ":" + u.plan + ":" + u.aiCreditsLimit + ":" + u.aiCreditsUsed} u={u} />
            ))}
          </tbody>
        </table>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>AI credit transactions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {ledger.length === 0 && <p className="text-sm text-muted-foreground">No AI credit transactions recorded yet.</p>}
          {ledger.map((tx) => {
            const u = allUsers.find((x) => x.id === tx.userId);
            return (
              <div key={tx.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs">
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {u?.name ?? tx.userId} · <span className="capitalize">{tx.type}</span> · {tx.reason}
                  </p>
                  <p className="text-muted-foreground">{when(tx.createdAt)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={tx.delta > 0 ? "warning" : tx.delta < 0 ? "success" : "muted"}>
                    {tx.delta > 0 ? `+${tx.delta}` : String(tx.delta)} used
                  </Badge>
                  <span className="font-medium">
                    {tx.usedAfter}/{tx.limitAfter}
                  </span>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
