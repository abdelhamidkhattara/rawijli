"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "@/components/ui/misc";
import { Label, Textarea } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { accessService, marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";
import type { Grant, Invitation, PermissionKey } from "@/shared/types/domain";

type BadgeVariant = "default" | "accent" | "success" | "warning" | "destructive" | "outline" | "muted" | "meta" | "tiktok";

const labels: { key: PermissionKey; title: string; hint: string }[] = [
  { key: "view_analytics", title: "View analytics", hint: "See Meta + TikTok numbers inside Rawijli" },
  { key: "draft_campaigns", title: "Draft campaigns", hint: "Build ads that sit in your approval queue" },
  { key: "schedule_posts", title: "Schedule organic posts", hint: "Place items on the content calendar" },
  { key: "upload_creatives", title: "Upload creatives", hint: "Drop images and video into the studio" },
  { key: "adjust_budgets", title: "Adjust budgets", hint: "Still requires Approve & Publish" },
];

function invStatusVariant(s: string): BadgeVariant {
  return s === "open" ? "warning" : s === "accepted" ? "success" : s === "declined" ? "muted" : "outline";
}

export default function TeamPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteForm, setInviteForm] = useState({ freelancerId: "", reason: "" });
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    marketplaceService
      .listInvitations({ workspaceId: ws })
      .then((rows) => {
        if (alive) setInvitations(rows);
      })
      .catch(() => {
        if (alive) setInvitations(db.invitations.filter((i) => i.workspaceId === ws));
      });
    return () => {
      alive = false;
    };
  }, [ws, db]);

  if (!user || !ws) return null;

  const grants = db.grants.filter((g) => g.workspaceId === ws);
  const freelancers = db.freelancers.filter((f) => f.vetting === "approved");

  function openInvite() {
    setInviteForm({ freelancerId: freelancers[0]?.id ?? "", reason: "" });
    setInviteOpen(true);
  }

  async function sendInvite(e: React.FormEvent) {
    e.preventDefault();
    const freelancerId = inviteForm.freelancerId || freelancers[0]?.id || "";
    if (!freelancerId) {
      toast.error("Pick a freelancer to invite.");
      return;
    }
    setInviting(true);
    try {
      await marketplaceService.createInvitation(ws, freelancerId, inviteForm.reason.trim() || undefined);
      toast.success("Invitation sent");
      setInviteOpen(false);
      setInviteForm({ freelancerId: "", reason: "" });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setInviting(false);
    }
  }

  async function toggleAccess(g: Grant, v: boolean) {
    setBusy(`access-${g.id}`);
    try {
      await accessService.setAccess(g.id, v);
      toast.success(v ? "Access granted" : "Access revoked");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function togglePermission(g: Grant, key: PermissionKey, v: boolean) {
    setBusy(`perm-${g.id}-${key}`);
    try {
      await accessService.setPermission(g.id, key, v);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function removeGrant(g: Grant) {
    if (!window.confirm("Remove this workspace grant? The freelancer will lose all access.")) return;
    setBusy(`remove-${g.id}`);
    try {
      await accessService.deleteGrant(g.id);
      toast.success("Grant removed");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function declineInvite(inv: Invitation) {
    setBusy(`inv-${inv.id}`);
    try {
      await marketplaceService.respondInvite(inv.id, false);
      toast("Invitation declined");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function removeInvitation(inv: Invitation) {
    if (!window.confirm("Remove this invitation?")) return;
    setBusy(`inv-${inv.id}`);
    try {
      await marketplaceService.deleteInvitation(inv.id);
      toast.success("Invitation removed");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Workspace access</h1>
          <p className="text-sm text-muted-foreground">One toggle. They work in Rawijli, not in Business Suite.</p>
        </div>
        <Button onClick={openInvite}>Invite freelancer</Button>
      </div>

      {grants.length === 0 && <p className="text-sm text-muted-foreground">Hire someone first — then their switchboard appears here.</p>}
      {grants.map((g) => {
        const f = db.freelancers.find((x) => x.id === g.freelancerId);
        return (
          <Card key={g.id}>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle>{f?.name ?? "Freelancer"}</CardTitle>
                <p className="text-sm text-muted-foreground">{f?.headline}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={g.accessEnabled ? "success" : "muted"}>{g.accessEnabled ? "Access on" : "Revoked"}</Badge>
                <Switch
                  checked={g.accessEnabled}
                  disabled={busy === `access-${g.id}`}
                  onCheckedChange={(v) => {
                    void toggleAccess(g, v);
                  }}
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {labels.map((l) => (
                <div key={l.key} className="flex items-center justify-between rounded-lg border px-3 py-2">
                  <div>
                    <p className="text-sm font-medium">{l.title}</p>
                    <p className="text-xs text-muted-foreground">{l.hint}</p>
                  </div>
                  <Switch
                    checked={!!g.permissions[l.key]}
                    disabled={!g.accessEnabled || busy === `perm-${g.id}-${l.key}`}
                    onCheckedChange={(v) => {
                      void togglePermission(g, l.key, v);
                    }}
                  />
                </div>
              ))}
              <div className="flex justify-end">
                <Button size="sm" variant="outline" disabled={busy === `remove-${g.id}`} onClick={() => removeGrant(g)}>
                  Remove grant
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardHeader>
          <CardTitle>Invitations</CardTitle>
          <p className="text-sm text-muted-foreground">Invite approved freelancers into this workspace.</p>
        </CardHeader>
        <CardContent className="space-y-2">
          {invitations.length === 0 && <p className="text-sm text-muted-foreground">No invitations yet.</p>}
          {invitations.map((inv) => {
            const f = db.freelancers.find((x) => x.id === inv.freelancerId);
            return (
              <div key={inv.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{f?.name ?? "Freelancer"}</p>
                  <p className="text-xs text-muted-foreground">
                    {inv.reason || f?.headline || "No note"} · {when(inv.createdAt)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={invStatusVariant(inv.status)}>{inv.status}</Badge>
                  {inv.status === "open" && (
                    <Button size="sm" variant="outline" disabled={busy === `inv-${inv.id}`} onClick={() => declineInvite(inv)}>
                      Decline
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy === `inv-${inv.id}`} onClick={() => removeInvitation(inv)}>
                    Remove
                  </Button>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <DialogTitle>Invite freelancer</DialogTitle>
          {freelancers.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No approved freelancers available to invite yet.</p>
          ) : (
            <form className="mt-4 space-y-3" onSubmit={sendInvite}>
              <div className="space-y-1">
                <Label>Freelancer</Label>
                <Select
                  value={inviteForm.freelancerId || freelancers[0]?.id}
                  onValueChange={(v) => setInviteForm({ ...inviteForm, freelancerId: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {freelancers.map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                        {f.headline ? ` · ${f.headline}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Reason (optional)</Label>
                <Textarea
                  value={inviteForm.reason}
                  onChange={(e) => setInviteForm({ ...inviteForm, reason: e.target.value })}
                  placeholder="Why are you inviting them?"
                />
              </div>
              <Button type="submit" className="w-full" disabled={inviting}>
                {inviting ? "Sending…" : "Send invitation"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
