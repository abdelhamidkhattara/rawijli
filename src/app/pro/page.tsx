"use client";

import { useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { toast } from "sonner";
import { CalendarPlus, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label } from "@/components/ui/input";
import { adsService, calendarService, clientWorkspaces, marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, roas } from "@/lib/format";
import type { CalendarItem, Platform } from "@/shared/types/domain";

type CreativePlatform = "instagram" | "facebook" | "tiktok";

export default function FreelancerDeskPage() {
  const { user } = useAuth();
  const db = useDb();

  const [wsSel, setWsSel] = useState("");
  const [draft, setDraft] = useState({ name: "Lookalike 3% test", budget: "70", platform: "meta" as Platform });
  const [post, setPost] = useState({
    title: "",
    caption: "",
    channel: "instagram" as CalendarItem["channel"],
    kind: "organic" as CalendarItem["kind"],
    date: format(new Date(), "yyyy-MM-dd"),
    time: "10:00",
  });
  const [creative, setCreative] = useState({ title: "", caption: "", platform: "instagram" as CreativePlatform });
  const [busy, setBusy] = useState<string | null>(null);

  if (!user || user.role !== "freelancer") return null;

  const fid = user.freelancerId ?? "";
  const clients = clientWorkspaces(fid);
  const ws = clients.some((c) => c.id === wsSel) ? wsSel : clients[0]?.id ?? "";
  const grant = db.grants.find((g) => g.freelancerId === fid && g.workspaceId === ws) ?? null;
  const campaigns = db.campaigns.filter((c) => c.workspaceId === ws);
  const openInvites = fid ? db.invitations.filter((i) => i.freelancerId === fid && i.status === "open") : [];

  async function run(key: string, fn: () => Promise<void>, successMessage?: string) {
    setBusy(key);
    try {
      await fn();
      if (successMessage) toast.success(successMessage);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const inviteCards = openInvites.map((i) => {
    const wsRow = db.workspaces.find((w) => w.id === i.workspaceId);
    return (
      <Card key={i.id}>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle>AI invitation</CardTitle>
            {wsRow && <Badge variant="muted">{wsRow.name}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{i.reason || "A workspace owner invited you to collaborate."}</p>
        </CardHeader>
        <CardContent className="flex gap-2">
          <Button
            size="sm"
            disabled={busy === `invite-${i.id}`}
            onClick={() => run(`invite-${i.id}`, async () => { await marketplaceService.respondInvite(i.id, true); }, "Accepted")}
          >
            Accept
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy === `invite-${i.id}`}
            onClick={() => run(`invite-${i.id}`, async () => { await marketplaceService.respondInvite(i.id, false); }, "Declined")}
          >
            Decline
          </Button>
        </CardContent>
      </Card>
    );
  });

  if (clients.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="font-display text-2xl font-bold">Client workspace switcher</h1>
        {inviteCards}
        <Card>
          <CardContent className="space-y-3 pt-5 text-sm text-muted-foreground">
            <p>You don&apos;t have access to any client workspace yet.</p>
            <p>Apply to an open brief — when an owner hires you, their workspace appears here as a dropdown.</p>
            <Button asChild variant="outline">
              <Link href="/pro/jobs">Browse open briefs</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-card sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-foreground">Client workspace switcher</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">No Facebook credentials. Permissions are whatever the owner toggled.</p>
        </div>
        <Select value={ws} onValueChange={setWsSel}>
          <SelectTrigger className="w-full sm:w-72">
            <SelectValue placeholder="Select client" />
          </SelectTrigger>
          <SelectContent>
            {clients.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {inviteCards}

      {!grant?.accessEnabled && (
        <p className="text-sm text-muted-foreground">This client hasn&apos;t granted access yet. Apply to an open brief from the job board.</p>
      )}

      {grant?.accessEnabled && (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border/80 bg-card/70 px-4 py-3.5">
            <span className="me-1 text-xs font-semibold text-muted-foreground">Active permissions</span>
            {Object.entries(grant.permissions).map(([k, v]) => (
              <Badge key={k} variant={v ? "success" : "muted"}>
                {k.replace(/_/g, " ")}: {v ? "on" : "off"}
              </Badge>
            ))}
          </div>

          {grant.permissions.view_analytics && (
            <Card>
              <CardHeader>
                <CardTitle>Client campaigns</CardTitle>
                <p className="text-xs text-muted-foreground">Read-only view — governed by “view analytics”</p>
              </CardHeader>
              <CardContent className="space-y-2">
                {campaigns.map((c) => (
                  <div key={c.id} className="flex items-center justify-between text-sm">
                    <span>{c.name}</span>
                    <span>
                      {money(c.spend)} · {roas(c.roas)}
                    </span>
                  </div>
                ))}
                {campaigns.length === 0 && <p className="text-sm text-muted-foreground">No campaigns yet.</p>}
              </CardContent>
            </Card>
          )}

          {grant.permissions.draft_campaigns && (
            <Card>
              <CardHeader>
                <CardTitle>Draft a campaign</CardTitle>
                <p className="text-xs text-muted-foreground">Goes to the owner&apos;s approval queue — no spend until they approve.</p>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-3">
                <div>
                  <Label>Name</Label>
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </div>
                <div>
                  <Label>Daily budget</Label>
                  <Input value={draft.budget} onChange={(e) => setDraft({ ...draft, budget: e.target.value })} />
                </div>
                <div className="flex items-end">
                  <Button
                    disabled={busy === "draft"}
                    onClick={() =>
                      run("draft", async () => {
                        if (!draft.name.trim()) throw new Error("Campaign name is required.");
                        const budget = Number(draft.budget);
                        if (!Number.isFinite(budget) || budget <= 0) throw new Error("Daily budget must be greater than zero.");
                        await adsService.createDraft({
                          workspaceId: ws,
                          name: draft.name,
                          platform: draft.platform,
                          objective: "Purchases",
                          dailyBudget: budget,
                          asFreelancer: true,
                        });
                      }, "Sent to owner approval queue")
                    }
                  >
                    Submit for approval
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {grant.permissions.schedule_posts && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <CalendarPlus className="mr-1 inline h-4 w-4" /> Schedule a post
                </CardTitle>
                <p className="text-xs text-muted-foreground">Dropped on the calendar as pending — owner approves before it goes live.</p>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <Label>Title</Label>
                    <Input value={post.title} onChange={(e) => setPost({ ...post, title: e.target.value })} placeholder="Texture reel — droplet" />
                  </div>
                  <div>
                    <Label>Caption</Label>
                    <Input value={post.caption} onChange={(e) => setPost({ ...post, caption: e.target.value })} />
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-4">
                  <div>
                    <Label>Channel</Label>
                    <Select value={post.channel} onValueChange={(v) => setPost({ ...post, channel: v as CalendarItem["channel"] })}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="instagram">Instagram</SelectItem>
                        <SelectItem value="facebook">Facebook</SelectItem>
                        <SelectItem value="tiktok">TikTok</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Type</Label>
                    <Select value={post.kind} onValueChange={(v) => setPost({ ...post, kind: v as CalendarItem["kind"] })}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="organic">Organic</SelectItem>
                        <SelectItem value="ad">Paid ad</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Date</Label>
                    <input type="date" className="h-10 w-full rounded-md border px-3 text-sm" value={post.date} onChange={(e) => setPost({ ...post, date: e.target.value })} />
                  </div>
                  <div>
                    <Label>Time</Label>
                    <input type="time" className="h-10 w-full rounded-md border px-3 text-sm" value={post.time} onChange={(e) => setPost({ ...post, time: e.target.value })} />
                  </div>
                </div>
                <div>
                  <Button
                    disabled={!post.title.trim() || busy === "schedule"}
                    onClick={() =>
                      run("schedule", async () => {
                        await calendarService.schedulePost({ workspaceId: ws, ...post, asFreelancer: true });
                        setPost({ title: "", caption: "", channel: "instagram", kind: "organic", date: format(new Date(), "yyyy-MM-dd"), time: "10:00" });
                      }, "Scheduled — awaiting owner approval")
                    }
                  >
                    Schedule (pending approval)
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {grant.permissions.upload_creatives && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <ImagePlus className="mr-1 inline h-4 w-4" /> Upload a creative
                </CardTitle>
                <p className="text-xs text-muted-foreground">Add an image or video to the client&apos;s studio library.</p>
              </CardHeader>
              <CardContent className="grid gap-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div>
                    <Label>Title</Label>
                    <Input value={creative.title} onChange={(e) => setCreative({ ...creative, title: e.target.value })} placeholder="Glass skin still" />
                  </div>
                  <div>
                    <Label>Caption</Label>
                    <Input value={creative.caption} onChange={(e) => setCreative({ ...creative, caption: e.target.value })} />
                  </div>
                </div>
                <div>
                  <Label>Platform</Label>
                  <Select value={creative.platform} onValueChange={(v) => setCreative({ ...creative, platform: v as CreativePlatform })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="instagram">Instagram</SelectItem>
                      <SelectItem value="facebook">Facebook</SelectItem>
                      <SelectItem value="tiktok">TikTok</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Button
                    disabled={!creative.title.trim() || busy === "creative"}
                    onClick={() =>
                      run("creative", async () => {
                        await calendarService.addCreative({
                          workspaceId: ws,
                          title: creative.title,
                          caption: creative.caption,
                          headline: creative.title,
                          hue: 200 + Math.floor(Math.random() * 120),
                          platform: creative.platform,
                        });
                        setCreative({ title: "", caption: "", platform: "instagram" });
                      }, "Creative added to client studio")
                    }
                  >
                    Upload creative
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {grant.permissions.adjust_budgets && campaigns[0] && (
            <Button
              variant="outline"
              disabled={busy === "budget"}
              onClick={() =>
                run("budget", async () => {
                  await adsService.requestBudgetChange(
                    campaigns[0].id,
                    campaigns[0].dailyBudget + 40,
                    "Requested from the freelancer desk after reviewing performance.",
                  );
                }, "Budget change queued")
              }
            >
              Request +$40 on first campaign
            </Button>
          )}
        </>
      )}
    </div>
  );
}
