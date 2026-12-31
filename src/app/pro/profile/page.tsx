"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { CreativeArt } from "@/components/creative-art";
import { profileService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { money } from "@/lib/format";
import type { FreelancerProfile, Platform, Skill } from "@/shared/types/domain";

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

function ProfileEditor({ f, userAvatar, userName }: { f: FreelancerProfile; userAvatar: string | null; userName: string }) {
  const [headline, setHeadline] = useState(f.headline ?? "");
  const [bio, setBio] = useState(f.bio ?? "");
  const [rate, setRate] = useState(String(f.hourlyRate || 50));
  const [location, setLocation] = useState(f.location ?? "");
  const [skills, setSkills] = useState<Skill[]>(f.skills);
  const [platforms, setPlatforms] = useState<Platform[]>(f.platforms);
  const [availability, setAvailability] = useState(f.availability ?? "");
  const [publicVisible, setPublicVisible] = useState(f.publicVisible);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarKey, setAvatarKey] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const [pkg, setPkg] = useState({ name: "", price: "500", detail: "" });
  const [folio, setFolio] = useState({ title: "", caption: "", kind: "image" as "image" | "video" });
  const [folioFile, setFolioFile] = useState<File | null>(null);
  const [folioKey, setFolioKey] = useState(0);
  const [editingFolioId, setEditingFolioId] = useState<string | null>(null);

  const [prevPublicVisibleProp, setPrevPublicVisibleProp] = useState(f.publicVisible);
  if (prevPublicVisibleProp !== f.publicVisible) {
    setPrevPublicVisibleProp(f.publicVisible);
    setPublicVisible(f.publicVisible);
  }

  async function run(key: string, fn: () => Promise<void>, success: string, after?: () => void) {
    setBusy(key);
    try {
      await fn();
      toast.success(success);
      after?.();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function save() {
    const rateNum = Number(rate);
    if (!Number.isFinite(rateNum) || rateNum < 1) {
      toast.error("Hourly rate must be at least 1.");
      return;
    }
    void run("save", () =>
      profileService.saveFreelancer(f.id, {
        headline,
        bio,
        hourlyRate: rateNum,
        location,
        availability,
        publicVisible,
        skills,
        platforms,
      }).then(() => undefined), "Profile saved");
  }

  function toggleSkill(s: Skill) {
    setSkills((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  }
  function togglePlatform(p: Platform) {
    setPlatforms((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));
  }

  const avatarSrc = f.avatar || userAvatar || "";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Profile &amp; portfolio</h1>
        <Badge variant={f.vetting === "approved" ? "success" : f.vetting === "rejected" ? "destructive" : "warning"}>{f.vetting}</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Basics</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Avatar src={avatarSrc} alt={userName} className="h-14 w-14" />
            <div className="flex-1">
              <Label htmlFor="avatar">Profile photo</Label>
              <Input
                key={avatarKey}
                id="avatar"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="mt-1.5"
                onChange={(e) => setAvatarFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <Button
              variant="outline"
              disabled={!avatarFile || busy === "avatar"}
              onClick={() => {
                if (!avatarFile) return;
                void run("avatar", () => profileService.uploadAvatar(avatarFile).then(() => undefined), "Avatar updated", () => {
                  setAvatarFile(null);
                  setAvatarKey((k) => k + 1);
                });
              }}
            >
              Upload
            </Button>
          </div>
          {f.vetting !== "approved" && f.vettingReason && (
            <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">Vetting note: {f.vettingReason}</p>
          )}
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
            <Button disabled={busy === "save"} onClick={save}>
              Save changes
            </Button>
            {f.vetting !== "approved" && (
              <Button
                variant="outline"
                disabled={busy === "vetting"}
                onClick={() => void run("vetting", () => profileService.submitVetting().then(() => undefined), "Submitted for vetting")}
              >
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
              <div key={p.id ?? p.name} className="flex items-center justify-between rounded-lg border px-3 py-2">
                <div>
                  <p className="text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">{p.detail}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-display font-semibold">{money(p.price)}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove package ${p.name}`}
                    onClick={() => {
                      toast.promise(profileService.removePackage(f.id, p.id ?? p.name), {
                        loading: "Removing package…",
                        success: "Package removed",
                        error: (err) => (err as Error).message,
                      });
                    }}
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
            disabled={!pkg.name.trim() || !pkg.detail.trim() || busy === "pkg-add"}
            onClick={() =>
              void run(
                "pkg-add",
                () => profileService.addPackage(f.id, { name: pkg.name.trim(), price: Number(pkg.price), detail: pkg.detail.trim() }).then(() => undefined),
                "Package added",
                () => setPkg({ name: "", price: "500", detail: "" }),
              )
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
                {p.path && p.kind === "image" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.path} alt={p.title} className="h-28 w-full object-cover" />
                ) : (
                  <CreativeArt hue={p.hue} title={p.title} className="h-28 rounded-none" />
                )}
                <div className="flex items-center justify-between gap-2 p-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{p.title}</p>
                    {p.caption && <p className="truncate text-[11px] text-muted-foreground">{p.caption}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditingFolioId(p.id);
                      setFolio({ title: p.title, caption: p.caption ?? "", kind: p.kind });
                      setFolioFile(null);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove portfolio ${p.title}`}
                    onClick={() => {
                      toast.promise(profileService.removePortfolio(f.id, p.id), {
                        loading: "Removing…",
                        success: "Removed",
                        error: (err) => (err as Error).message,
                      });
                    }}
                  >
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
            <div className="sm:col-span-3">
              {editingFolioId ? (
                <p className="text-xs text-muted-foreground">Editing title, caption, kind, and hue — uploaded media stays unchanged.</p>
              ) : (
                <Input
                  key={folioKey}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                  onChange={(e) => setFolioFile(e.target.files?.[0] ?? null)}
                />
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!folio.title.trim() || busy === "folio-add"}
              onClick={() =>
                void run(
                  "folio-add",
                  () =>
                    editingFolioId
                      ? profileService
                          .updatePortfolio(editingFolioId, {
                            title: folio.title.trim(),
                            caption: folio.caption,
                            kind: folio.kind,
                            hue: 180 + Math.floor(Math.random() * 160),
                          })
                          .then(() => undefined)
                      : profileService
                          .addPortfolio(f.id, {
                            title: folio.title.trim(),
                            caption: folio.caption,
                            kind: folio.kind,
                            hue: 180 + Math.floor(Math.random() * 160),
                            ...(folioFile ? { file: folioFile } : {}),
                          })
                          .then(() => undefined),
                  editingFolioId ? "Portfolio updated" : "Portfolio item added",
                  () => {
                    setFolio({ title: "", caption: "", kind: "image" });
                    setFolioFile(null);
                    setFolioKey((k) => k + 1);
                    setEditingFolioId(null);
                  },
                )
              }
            >
              <Plus className="h-4 w-4" /> {editingFolioId ? "Update portfolio item" : "Add portfolio item"}
            </Button>
            {editingFolioId && (
              <Button
                variant="ghost"
                onClick={() => {
                  setEditingFolioId(null);
                  setFolio({ title: "", caption: "", kind: "image" });
                }}
              >
                Cancel edit
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default function FreelancerProfilePage() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user?.freelancerId ?? "";
  const [fetched, setFetched] = useState<FreelancerProfile | null>(null);

  useEffect(() => {
    if (!fid) return;
    let alive = true;
    profileService
      .get()
      .then((p) => {
        if (alive) setFetched(p);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [fid, db]);

  if (!user || user.role !== "freelancer") return null;
  const f = db.freelancers.find((x) => x.id === fid) ?? fetched;
  if (!f) return <p className="text-sm text-muted-foreground">Loading profile…</p>;
  return <ProfileEditor key={f.id} f={f} userAvatar={user.avatar} userName={user.name} />;
}
