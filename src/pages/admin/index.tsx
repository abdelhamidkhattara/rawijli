import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { adminService, refreshState } from "@/services";
import { useDb } from "@/hooks/use-db";
import { money } from "@/lib/format";

export function AdminHome() {
  const db = useDb();
  const snap = adminService.snapshot();
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Platform health</h1>
        <Button variant="outline" onClick={() => refreshState().then(() => toast("Data refreshed"))}>
          Refresh data
        </Button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Users", snap.users.length],
          ["Workspaces", snap.workspaces.length],
          ["Marketplace GMV", money(snap.gmv)],
          ["AI credits used", snap.aiUsed],
        ].map(([k, v]) => (
          <Card key={k as string}>
            <CardHeader>
              <p className="text-xs uppercase text-muted-foreground">{k}</p>
              <CardTitle className="text-2xl">{v}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Subscriptions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {db.users
            .filter((u) => u.role === "owner")
            .map((u) => (
              <div key={u.id} className="flex justify-between">
                <span>
                  {u.company} · {u.email}
                </span>
                <Badge>{u.plan}</Badge>
              </div>
            ))}
        </CardContent>
      </Card>
    </div>
  );
}

function UserRow({ u }: { u: ReturnType<typeof useDb>["users"][number] }) {
  const [status, setStatus] = useState(u.status);
  const [plan, setPlan] = useState(u.plan ?? "starter");
  const [limit, setLimit] = useState(String(u.aiCreditsLimit));
  const [used, setUsed] = useState(String(u.aiCreditsUsed));
  const dirty =
    status !== u.status || plan !== (u.plan ?? "starter") || Number(limit) !== u.aiCreditsLimit || Number(used) !== u.aiCreditsUsed;

  function save() {
    adminService
      .updateUser(u.id, {
        status,
        plan: u.role === "owner" ? (plan as "starter" | "growth" | "scale") : undefined,
        aiCreditsLimit: Number(limit),
        aiCreditsUsed: Number(used),
      })
      .then(() => toast.success("User updated"));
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
          <input value={used} onChange={(e) => setUsed(e.target.value)} className="h-9 w-16 rounded-md border bg-card px-2 text-sm" />
          <span className="text-muted-foreground">/</span>
          <input value={limit} onChange={(e) => setLimit(e.target.value)} className="h-9 w-16 rounded-md border bg-card px-2 text-sm" />
        </div>
      </td>
      <td className="px-3 py-2 align-top">
        <div className="flex gap-1">
          <Button size="sm" variant="outline" disabled={!dirty} onClick={save}>
            Save
          </Button>
          {u.status !== "suspended" ? (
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

export function AdminUsers() {
  const db = useDb();
  return (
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
          {db.users.map((u) => (
            <UserRow key={u.id + ":" + u.status + ":" + u.plan + ":" + u.aiCreditsLimit + ":" + u.aiCreditsUsed} u={u} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminVetting() {
  const db = useDb();
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Freelancer vetting</h1>
      {db.freelancers.map((f) => (
        <Card key={f.id}>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>{f.name}</CardTitle>
              <p className="text-sm text-muted-foreground">{f.headline}</p>
            </div>
            <Badge variant={f.vetting === "approved" ? "success" : f.vetting === "pending" ? "warning" : "destructive"}>{f.vetting}</Badge>
          </CardHeader>
          {f.vetting === "pending" && (
            <CardContent className="flex gap-2">
              <Button onClick={() => adminService.vet(f.id, "approved").then(() => toast.success("Approved"))}>Approve</Button>
              <Button variant="outline" onClick={() => adminService.vet(f.id, "rejected")}>
                Reject
              </Button>
            </CardContent>
          )}
        </Card>
      ))}
    </div>
  );
}

export function AdminDisputes() {
  const db = useDb();
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Escrow & disputes</h1>
      {db.disputes.map((d) => {
        const ct = db.contracts.find((c) => c.id === d.contractId);
        return (
          <Card key={d.id}>
            <CardHeader>
              <CardTitle>{ct?.title ?? d.contractId}</CardTitle>
              <p className="text-sm text-muted-foreground">{d.reason}</p>
            </CardHeader>
            <CardContent>
              {d.status === "open" ? (
                <Button onClick={() => adminService.resolveDispute(d.id).then(() => toast.success("Resolved"))}>Mark resolved</Button>
              ) : (
                <Badge variant="success">{d.status}</Badge>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
