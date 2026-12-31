"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/input";
import { Avatar, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import type { FreelancerProfile } from "@/shared/types/domain";

export default function MarketplaceProfilePage() {
  const { user } = useAuth();
  const db = useDb();
  const params = useParams();
  const rawId = params?.id;
  const id = Array.isArray(rawId) ? rawId[0] ?? "" : rawId ?? "";
  const ws = user?.workspaceId ?? "";

  const [profile, setProfile] = useState<FreelancerProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [jobId, setJobId] = useState("");
  const [hiring, setHiring] = useState(false);
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await marketplaceService
        .fetchProfile(id)
        .then((f) => {
          if (!alive) return;
          setProfile(f);
          setLoading(false);
        })
        .catch(() => {
          if (!alive) return;
          const fallback = db.freelancers.find((f) => f.id === id) ?? null;
          setProfile(fallback);
          setLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [id, db]);

  if (!user || !ws) return null;

  if (loading && !profile) {
    return <p className="text-sm text-muted-foreground">Loading profile…</p>;
  }

  if (!profile) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Link href="/app/marketplace" className="inline-block text-sm text-primary">
          ← Back to marketplace
        </Link>
        <p className="text-sm text-muted-foreground">This freelancer profile could not be found.</p>
      </div>
    );
  }

  const jobs = db.jobs.filter((j) => j.workspaceId === ws && (j.status === "open" || j.status === "reviewing"));
  const selectedJobId = jobId || jobs[0]?.id || "";
  const selectedJob = jobs.find((j) => j.id === selectedJobId) ?? null;
  const grant = db.grants.find((g) => g.workspaceId === ws && g.freelancerId === profile.id) ?? null;
  const openInvite = db.invitations.find((i) => i.workspaceId === ws && i.freelancerId === profile.id && i.status === "open") ?? null;

  async function hire() {
    if (!profile || !selectedJobId) return;
    setHiring(true);
    try {
      await marketplaceService.hire(selectedJobId, profile.id);
      toast.success(`Hired ${profile.name}. Access granted — toggle permissions anytime.`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setHiring(false);
    }
  }

  async function invite() {
    if (!profile) return;
    setInviting(true);
    try {
      await marketplaceService.createInvitation(ws, profile.id);
      toast.success(`Invitation sent to ${profile.name}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setInviting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/app/marketplace" className="inline-block text-sm text-primary">
        ← Back to marketplace
      </Link>

      <div className="flex items-start gap-4">
        <Avatar src={profile.avatar ?? ""} alt={profile.name} className="h-14 w-14" />
        <div className="min-w-0">
          <h1 className="font-display text-3xl font-bold">{profile.name}</h1>
          <p className="text-muted-foreground">{profile.headline}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="muted">
              {profile.rating.toFixed(1)} ★ · {profile.reviews} reviews
            </Badge>
            <span className="font-medium">${profile.hourlyRate}/hr</span>
            {profile.skills.map((s) => (
              <Badge key={s} variant="muted">
                {s.replace("_", " ")}
              </Badge>
            ))}
            {profile.platforms.map((p) => (
              <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                {p}
              </Badge>
            ))}
          </div>
        </div>
      </div>

      <p className="text-sm leading-relaxed">{profile.bio}</p>

      {profile.badges.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {profile.badges.map((b) => (
            <Badge key={b}>{b}</Badge>
          ))}
        </div>
      )}

      {profile.packages.length > 0 && (
        <div>
          <h2 className="font-display text-lg font-semibold">Packages</h2>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {profile.packages.map((p, i) => (
              <Card key={p.id ?? i}>
                <CardContent className="pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium">{p.name}</p>
                    <span className="text-sm font-semibold">${p.price}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{p.detail}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {profile.portfolio.length > 0 && (
        <div>
          <h2 className="font-display text-lg font-semibold">Portfolio</h2>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {profile.portfolio.map((p) => (
              <CreativeArt key={p.id} hue={p.hue} title={p.title} className="h-36" />
            ))}
          </div>
        </div>
      )}

      <Card>
        <CardContent className="space-y-3 pt-5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {grant ? (
              <Badge variant={grant.accessEnabled ? "success" : "muted"}>{grant.accessEnabled ? "Access granted" : "Access revoked"}</Badge>
            ) : (
              <Badge variant="muted">No workspace access yet</Badge>
            )}
            {openInvite && <Badge variant="warning">Invitation open</Badge>}
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div className="space-y-1">
              <Label>Hire onto brief</Label>
              {jobs.length > 0 ? (
                <Select value={selectedJobId} onValueChange={setJobId}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {jobs.map((j) => (
                      <SelectItem key={j.id} value={j.id}>
                        {j.title} · {j.status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm text-muted-foreground">
                  No open or reviewing briefs
                </div>
              )}
            </div>
            <Button disabled={!selectedJobId || hiring} onClick={hire}>
              {hiring ? "Hiring…" : selectedJob ? `Hire onto open brief “${selectedJob.title}”` : "Hire"}
            </Button>
          </div>
          {jobs.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Post an open brief first, then hire. Or enable access from the Access page after a contract exists.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button variant="outline" size="sm" disabled={inviting} onClick={invite}>
              {inviting ? "Inviting…" : "Invite to workspace"}
            </Button>
            <span className="text-xs text-muted-foreground">Invite first, or hire directly from a brief.</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
