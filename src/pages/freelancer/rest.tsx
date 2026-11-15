import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { CreativeArt } from "@/components/creative-art";
import { contractService, deliverableService, profileService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useLanguage } from "@/i18n";
import { money } from "@/lib/format";
import type { Platform, Skill } from "@/types";

const skillOptions: { id: Skill; label: string }[] = [
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Graphic design" },
  { id: "video_editing", label: "Video editing" },
  { id: "copywriting", label: "Copywriting" },
];

const platformOptions: { id: Platform; label: string }[] = [
  { id: "meta", label: "Meta (FB/IG)" },
  { id: "tiktok", label: "TikTok" },
];

function ToggleChip({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
        on ? "border-primary bg-primary/10 text-primary-700" : "hover:bg-muted"
      }`}
    >
      {label}
    </button>
  );
}

export function FreelancerProfile() {
  const { user } = useAuth();
  const db = useDb();
  const { t } = useLanguage();
  const f = db.freelancers.find((x) => x.id === user!.freelancerId)!;
  const [headline, setHeadline] = useState(() => t(f.headline));
  const [bio, setBio] = useState(() => t(f.bio));
  const [rate, setRate] = useState(String(f.hourlyRate));
  const [location, setLocation] = useState(() => t(f.location));
  const [skills, setSkills] = useState<Skill[]>(f.skills);
  const [platforms, setPlatforms] = useState<Platform[]>(f.platforms);
  const [availability, setAvailability] = useState(() => t(f.availability));
  const [publicVisible, setPublicVisible] = useState(f.publicVisible);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);

  const [pkg, setPkg] = useState({ name: "", price: "500", detail: "" });
  const [folio, setFolio] = useState({ title: "", caption: "", kind: "image" as "image" | "video" });

  function save() {
    profileService
      .saveFreelancer(f.id, { headline, bio, hourlyRate: Number(rate), location, availability, publicVisible, skills, platforms })
      .then(() => toast.success("Profile saved"));
  }

  function uploadAvatar() {
    if (!avatarFile) return;
    profileService
      .uploadAvatar(avatarFile)
      .then(() => {
        toast.success("Avatar updated");
        setAvatarFile(null);
      })
      .catch((err) => toast.error((err as Error).message));
  }

  function toggleSkill(s: Skill) {
    setSkills((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }
  function togglePlatform(p: Platform) {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Profile & portfolio</h1>
        <Badge variant={f.vetting === "approved" ? "success" : "warning"}>{f.vetting}</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Basics</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar src={user!.avatar} alt={user!.name} className="h-14 w-14" />
            <div className="flex-1">
              <Label htmlFor="avatar">Profile photo</Label>
              <Input id="avatar" type="file" accept="image/png,image/jpeg,image/webp" className="mt-1.5" onChange={(e) => setAvatarFile(e.target.files?.[0] ?? null)} />
            </div>
            <Button variant="outline" disabled={!avatarFile} onClick={uploadAvatar}>
              Upload
            </Button>
          </div>
          <div>
            <Label>Headline</Label>
            <Input className="mt-1.5" value={headline} onChange={(e) => setHeadline(e.target.value)} />
          </div>
          <div>
            <Label>Bio</Label>
            <Textarea className="mt-1.5" value={bio} onChange={(e) => setBio(e.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label>Hourly rate (USD)</Label>
              <Input className="mt-1.5" type="number" min="1" value={rate} onChange={(e) => setRate(e.target.value)} />
            </div>
            <div>
              <Label>Location</Label>
              <Input className="mt-1.5" value={location} onChange={(e) => setLocation(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Availability</Label>
            <Input className="mt-1.5" value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="Available now" />
          </div>
          <div className="flex items-center justify-between rounded-lg border px-3 py-2">
            <div>
              <p className="text-sm font-medium">Public profile</p>
              <p className="text-xs text-muted-foreground">Visible in the public freelancer directory</p>
            </div>
            <Switch checked={publicVisible} onCheckedChange={setPublicVisible} />
          </div>
          <div>
            <Label>Skills</Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {skillOptions.map((s) => (
                <ToggleChip key={s.id} label={s.label} on={skills.includes(s.id)} onClick={() => toggleSkill(s.id)} />
              ))}
            </div>
          </div>
          <div>
            <Label>Platforms</Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {platformOptions.map((p) => (
                <ToggleChip key={p.id} label={p.label} on={platforms.includes(p.id)} onClick={() => togglePlatform(p.id)} />
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={save}>Save changes</Button>
            {f.vetting !== "approved" && (
              <Button variant="outline" onClick={() => profileService.submitVetting().then(() => toast.success("Submitted for vetting"))}>
                Submit for vetting
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Pricing packages</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-3">
            {f.packages.map((p) => (
              <div key={p.name} className="flex items-center justify-between rounded-lg border px-3 py-2">
                <div>
                  <p className="text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{p.detail}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-display font-semibold">{money(p.price)}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => profileService.removePackage(f.id, p.name).then(() => toast("Package removed"))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3">
            <Input placeholder="Package name" value={pkg.name} onChange={(e) => setPkg({ ...pkg, name: e.target.value })} />
            <Input placeholder="Price" type="number" min="1" value={pkg.price} onChange={(e) => setPkg({ ...pkg, price: e.target.value })} />
            <Input placeholder="Detail" value={pkg.detail} onChange={(e) => setPkg({ ...pkg, detail: e.target.value })} />
          </div>
          <Button
            variant="outline"
            disabled={!pkg.name.trim()}
            onClick={() =>
              profileService
                .addPackage(f.id, { name: pkg.name, price: Number(pkg.price), detail: pkg.detail })
                .then(() => {
                  toast.success("Package added");
                  setPkg({ name: "", price: "500", detail: "" });
                })
            }
          >
            <Plus className="h-4 w-4" /> Add package
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Portfolio</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {f.portfolio.map((p) => (
              <div key={p.id} className="relative overflow-hidden rounded-lg border">
                <CreativeArt hue={p.hue} title={p.title} className="h-28 rounded-none" />
                <div className="flex items-center justify-between gap-2 p-2">
                  <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{p.caption}</p>
                  <Button size="icon" variant="ghost" onClick={() => profileService.removePortfolio(f.id, p.id).then(() => toast("Removed"))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="grid gap-3 rounded-lg border p-3 sm:grid-cols-3">
            <Input placeholder="Title" value={folio.title} onChange={(e) => setFolio({ ...folio, title: e.target.value })} />
            <Input placeholder="Caption" value={folio.caption} onChange={(e) => setFolio({ ...folio, caption: e.target.value })} />
            <Select value={folio.kind} onValueChange={(v) => setFolio({ ...folio, kind: v as "image" | "video" })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="image">Image</SelectItem>
                <SelectItem value="video">Video</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            disabled={!folio.title.trim()}
            onClick={() =>
              profileService
                .addPortfolio(f.id, {
                  title: folio.title,
                  caption: folio.caption,
                  kind: folio.kind,
                  hue: 180 + Math.floor(Math.random() * 160),
                })
                .then(() => {
                  toast.success("Portfolio item added");
                  setFolio({ title: "", caption: "", kind: "image" });
                })
            }
          >
            <Plus className="h-4 w-4" /> Add portfolio item
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export function FreelancerContracts() {
  const { user } = useAuth();
  const db = useDb();
  const rows = db.contracts.filter((c) => c.freelancerId === user!.freelancerId);
  const [disputeContract, setDisputeContract] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Contracts & milestones</h1>
      {rows.map((c) => {
        const ws = db.workspaces.find((w) => w.id === c.workspaceId);
        return (
          <Card key={c.id}>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle>{c.title}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  {ws?.name} · {money(c.amount)} · {c.status}
                </p>
              </div>
              {c.status === "active" && (
                <Button size="sm" variant="outline" onClick={() => setDisputeContract(c.id)}>
                  Open dispute
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2">
              {c.milestones.map((m) => (
                <div key={m.id} className="flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
                  <div>
                    <p className="font-medium">{m.title}</p>
                    <p className="text-xs text-muted-foreground">{money(m.amount)} · {m.status}</p>
                  </div>
                  {m.status === "pending" && (
                    <Button size="sm" variant="outline" onClick={() => contractService.milestone(m.id, "submit").then(() => toast.success("Milestone submitted"))}>
                      Submit
                    </Button>
                  )}
                  {m.status !== "pending" && <Badge variant={m.status === "paid" ? "success" : "muted"}>{m.status}</Badge>}
                </div>
              ))}
            </CardContent>
          </Card>
        );
      })}
      {rows.length === 0 && <p className="text-sm text-muted-foreground">No contracts yet. Apply to a brief to get hired.</p>}

      <Dialog open={!!disputeContract} onOpenChange={() => setDisputeContract(null)}>
        <DialogContent>
          <DialogTitle>Open a dispute</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">Explain the problem. Rawijli admin will review the escrow and both parties.</p>
          <Textarea className="mt-3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Describe what went wrong…" />
          <Button
            className="mt-3 w-full"
            disabled={reason.trim().length < 10}
            onClick={() =>
              contractService
                .openDispute(disputeContract!, reason)
                .then(() => {
                  toast.success("Dispute opened");
                  setDisputeContract(null);
                  setReason("");
                })
            }
          >
            Submit dispute
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DeliverableCard({ d }: { d: import("@/types").Deliverable }) {
  const [comment, setComment] = useState("");
  const [resubmit, setResubmit] = useState(false);
  const [notes, setNotes] = useState("");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between">
        <div>
          <CardTitle>{d.title}</CardTitle>
          <p className="text-xs text-muted-foreground">
            {d.notes} · v{d.currentVersion}
          </p>
        </div>
        <Badge variant={d.status === "approved" ? "success" : d.status === "revision" ? "warning" : "muted"}>{d.status}</Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {d.versions.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Versions</p>
            {d.versions.map((v) => (
              <div key={v.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>v{v.version}</span>
                <span className="text-xs text-muted-foreground">
                  {v.filePath || v.link ? (v.link ? "Link provided" : "File attached") : "Notes only"}
                </span>
              </div>
            ))}
          </div>
        )}

        {d.comments.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Comments</p>
            {d.comments.map((c) => (
              <p key={c.id} className="rounded-md bg-muted px-3 py-2 text-sm">{c.body}</p>
            ))}
          </div>
        )}

        {d.status === "revision" && !resubmit && (
          <Button size="sm" variant="outline" onClick={() => setResubmit(true)}>
            Resubmit revision
          </Button>
        )}

        {resubmit && (
          <div className="space-y-2 rounded-lg border p-3">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Revision notes" />
            <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Link (optional)" />
            <Input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() =>
                  deliverableService
                    .resubmit(d.id, { notes, link: link || undefined, file: file ?? undefined })
                    .then(() => {
                      toast.success("Resubmitted");
                      setResubmit(false);
                      setNotes("");
                      setLink("");
                      setFile(null);
                    })
                }
              >
                Send
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setResubmit(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment" />
          <Button
            size="sm"
            variant="outline"
            disabled={!comment.trim()}
            onClick={() =>
              deliverableService.comment(d.id, comment).then(() => {
                toast.success("Comment added");
                setComment("");
              })
            }
          >
            Post
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function FreelancerDeliverables() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user!.freelancerId!;
  const rows = db.deliverables.filter((d) => d.freelancerId === fid);
  const ct = db.contracts.find((c) => c.freelancerId === fid);
  const [title, setTitle] = useState("Weekly performance report");
  const [notes, setNotes] = useState("ROAS by campaign, pause recommendation, next tests.");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Deliverables & reports</h1>
      {ct && (
        <Card>
          <CardHeader>
            <CardTitle>Submit to {db.workspaces.find((w) => w.id === ct.workspaceId)?.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Link (optional)" />
            <Input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <Button
              onClick={() =>
                deliverableService
                  .submit(ct.id, title, notes, file ?? undefined, link || undefined)
                  .then(() => {
                    toast.success("Submitted for client review");
                    setNotes("ROAS by campaign, pause recommendation, next tests.");
                    setLink("");
                    setFile(null);
                  })
              }
            >
              Submit
            </Button>
          </CardContent>
        </Card>
      )}
      {rows.map((d) => (
        <DeliverableCard key={d.id} d={d} />
      ))}
    </div>
  );
}
