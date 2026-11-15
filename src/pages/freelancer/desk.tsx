import { useState } from "react";
import { Link } from "react-router-dom";
import { format } from "date-fns";
import { toast } from "sonner";
import { CalendarPlus, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { adsService, calendarService, clientWorkspaces, marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money, roas } from "@/lib/format";
import type { CalendarItem, Platform } from "@/types";

export function FreelancerDesk() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user!.freelancerId!;
  const clients = clientWorkspaces(fid);
  const [ws, setWs] = useState(clients[0]?.id ?? "");
  const grant = db.grants.find((g) => g.freelancerId === fid && g.workspaceId === ws);
  const campaigns = db.campaigns.filter((c) => c.workspaceId === ws);
  const invites = db.invitations.filter((i) => i.freelancerId === fid);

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

  if (clients.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="font-display text-2xl font-bold">Client workspace switcher</h1>
        <Card>
          <CardContent className="space-y-3 pt-5 text-sm text-muted-foreground">
            <p>You don't have access to any client workspace yet.</p>
            <p>Apply to an open brief — when an owner hires you, their workspace appears here as a dropdown.</p>
            <Button asChild variant="outline">
              <Link to="/pro/jobs">Browse open briefs</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold">Client workspace switcher</h1>
          <p className="text-sm text-muted-foreground">No Facebook credentials. Permissions are whatever the owner toggled.</p>
        </div>
        <Select value={ws} onValueChange={setWs}>
          <SelectTrigger className="w-64">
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

      {invites.filter((i) => i.status === "open").map((i) => (
        <Card key={i.id}>
          <CardHeader>
            <CardTitle>AI invitation</CardTitle>
            <p className="text-sm text-muted-foreground">{i.reason}</p>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Button size="sm" onClick={() => marketplaceService.respondInvite(i.id, true).then(() => toast.success("Accepted"))}>
              Accept
            </Button>
            <Button size="sm" variant="outline" onClick={() => marketplaceService.respondInvite(i.id, false)}>
              Decline
            </Button>
          </CardContent>
        </Card>
      ))}

      {!grant?.accessEnabled && (
        <p className="text-sm text-muted-foreground">This client hasn't granted access yet. Apply to an open brief from the job board.</p>
      )}

      {grant?.accessEnabled && (
        <>
          <div className="flex flex-wrap gap-2">
            {Object.entries(grant.permissions).map(([k, v]) => (
              <Badge key={k} variant={v ? "success" : "muted"}>
                {k.replace("_", " ")}: {v ? "on" : "off"}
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
                <p className="text-xs text-muted-foreground">Goes to the owner's approval queue — no spend until they approve.</p>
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
                    onClick={() =>
                      adsService
                        .createDraft({
                          workspaceId: ws,
                          name: draft.name,
                          platform: draft.platform,
                          objective: "Purchases",
                          dailyBudget: Number(draft.budget),
                          asFreelancer: true,
                        })
                        .then(() => toast.success("Sent to owner approval queue"))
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
                    disabled={!post.title.trim()}
                    onClick={() =>
                      calendarService
                        .schedulePost({ workspaceId: ws, ...post, asFreelancer: true })
                        .then(() => {
                          toast.success("Scheduled — awaiting owner approval");
                          setPost({ title: "", caption: "", channel: "instagram", kind: "organic", date: format(new Date(), "yyyy-MM-dd"), time: "10:00" });
                        })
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
                <p className="text-xs text-muted-foreground">Add an image or video to the client's studio library.</p>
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
                    disabled={!creative.title.trim()}
                    onClick={() =>
                      calendarService
                        .addCreative({
                          workspaceId: ws,
                          title: creative.title,
                          caption: creative.caption,
                          headline: creative.title,
                          hue: 200 + Math.floor(Math.random() * 120),
                          platform: creative.platform,
                        })
                        .then(() => {
                          toast.success("Creative added to client studio");
                          setCreative({ title: "", caption: "", platform: "instagram" });
                        })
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
              onClick={() =>
                adsService.requestBudgetChange(ws, campaigns[0].id, campaigns[0].dailyBudget + 40).then(() => toast("Budget change queued"))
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

type CreativePlatform = "instagram" | "facebook" | "tiktok";
