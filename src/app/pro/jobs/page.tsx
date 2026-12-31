"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { money } from "@/lib/format";
import type { JobBrief, Paginated, Platform, Skill } from "@/shared/types/domain";

const skills: { id: Skill | "all"; label: string }[] = [
  { id: "all", label: "All skills" },
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Design" },
  { id: "video_editing", label: "Video" },
  { id: "copywriting", label: "Copy" },
];

export default function FreelancerJobsPage() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user?.freelancerId ?? "";
  const [status, setStatus] = useState<JobBrief["status"] | "all">("open");
  const [skill, setSkill] = useState<Skill | "all">("all");
  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<JobBrief> | null>(null);
  const [loading, setLoading] = useState(true);

  const [jobId, setJobId] = useState<string | null>(null);
  const [cover, setCover] = useState("I can start this week and work entirely inside your Rawijli workspace.");
  const [bid, setBid] = useState("1200");
  const [days, setDays] = useState("7");
  const [submitting, setSubmitting] = useState(false);
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);

  useEffect(() => {
    if (!fid) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await marketplaceService
        .listJobs({ status, skill, platform, q: debouncedQ, page, perPage: 6 })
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
  }, [fid, status, skill, platform, debouncedQ, page, db]);

  if (!user || user.role !== "freelancer") return null;

  const ownProfile = db.freelancers.find((f) => f.id === fid) ?? null;
  const rows = result?.items ?? [];

  async function submitProposal(e: React.FormEvent) {
    e.preventDefault();
    if (!jobId) return;
    const bidNum = Number(bid);
    const daysNum = Number(days);
    if (!cover.trim()) {
      toast.error("Cover note is required.");
      return;
    }
    if (!Number.isFinite(bidNum) || bidNum <= 0) {
      toast.error("Bid must be greater than 0.");
      return;
    }
    if (!Number.isInteger(daysNum) || daysNum < 1) {
      toast.error("Days must be at least 1.");
      return;
    }
    setSubmitting(true);
    try {
      await marketplaceService.propose(jobId, cover.trim(), bidNum, daysNum);
      toast.success("Proposal sent");
      setJobId(null);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Open briefs</h1>
      </div>

      {ownProfile && ownProfile.vetting !== "approved" && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5 text-sm">
            <p className="text-muted-foreground">
              Only vetted freelancers can send proposals. Your profile vetting status is <span className="font-medium text-foreground">{ownProfile.vetting}</span>.
            </p>
            <Button size="sm" variant="outline" asChild>
              <Link href="/pro/profile">Go to profile vetting</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-full sm:max-w-xs"
          placeholder="Search briefs"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as JobBrief["status"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="reviewing">Reviewing</SelectItem>
            <SelectItem value="hired">Hired</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
            <SelectItem value="all">All statuses</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={skill}
          onValueChange={(v) => {
            setSkill(v as Skill | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {skills.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={platform}
          onValueChange={(v) => {
            setPlatform(v as Platform | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All platforms</SelectItem>
            <SelectItem value="meta">Meta</SelectItem>
            <SelectItem value="tiktok">TikTok</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading && rows.length === 0 && <p className="text-sm text-muted-foreground">Loading briefs…</p>}
      {!loading && rows.length === 0 && <p className="text-sm text-muted-foreground">No briefs match these filters.</p>}

      {rows.map((j) => {
        const ws = db.workspaces.find((w) => w.id === j.workspaceId);
        const mine = db.proposals.find((p) => p.jobId === j.id && p.freelancerId === fid);
        const canSendOrUpdate = j.status === "open" && ownProfile?.vetting === "approved";
        return (
          <Card key={j.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{j.title}</CardTitle>
                  <p className="text-sm text-muted-foreground">
                    {j.workspaceName || ws?.name || "Client workspace"} · {money(j.budget)} · {j.durationDays ?? 14} days
                  </p>
                </div>
                <Badge variant={j.status === "open" ? "success" : "muted"}>{j.status}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              {j.description && <p className="text-sm">{j.description}</p>}
              <div className="mt-2 flex flex-wrap gap-1">
                {j.skills.map((s) => (
                  <Badge key={s} variant="muted">
                    {s.replace(/_/g, " ")}
                  </Badge>
                ))}
                {(j.platforms ?? []).map((p) => (
                  <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                    {p}
                  </Badge>
                ))}
              </div>
              {mine && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <p className="text-sm text-success">Proposal sent (${mine.bid})</p>
                  <Badge variant={mine.status === "accepted" ? "success" : mine.status === "shortlisted" ? "accent" : mine.status === "withdrawn" ? "muted" : mine.status === "declined" ? "destructive" : "default"}>
                    {mine.status}
                  </Badge>
                  {mine.status !== "withdrawn" && mine.status !== "accepted" && j.status !== "hired" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={withdrawingId === mine.id}
                      onClick={async () => {
                        setWithdrawingId(mine.id);
                        try {
                          await marketplaceService.reviewProposal(mine.id, "withdrawn");
                          toast.success("Proposal withdrawn");
                        } catch (err) {
                          toast.error((err as Error).message);
                        } finally {
                          setWithdrawingId(null);
                        }
                      }}
                    >
                      {withdrawingId === mine.id ? "Withdrawing…" : "Withdraw"}
                    </Button>
                  )}
                </div>
              )}
              {canSendOrUpdate && (
                <Button
                  className="mt-3"
                  size="sm"
                  onClick={() => {
                    setJobId(j.id);
                    setCover(mine?.cover ?? "I can start this week and work entirely inside your Rawijli workspace.");
                    setBid(String(mine?.bid ?? j.budget));
                    setDays(String(mine?.days ?? j.durationDays ?? 7));
                  }}
                >
                  {mine ? "Update proposal" : "Send proposal"}
                </Button>
              )}
            </CardContent>
          </Card>
        );
      })}

      <Pagination meta={result?.meta} onPage={setPage} />

      <Dialog open={!!jobId} onOpenChange={(open) => { if (!open) setJobId(null); }}>
        <DialogContent>
          <DialogTitle>Proposal</DialogTitle>
          <form className="mt-3 space-y-3" onSubmit={submitProposal}>
            <Label>Cover</Label>
            <Textarea value={cover} onChange={(e) => setCover(e.target.value)} />
            <Label>Bid</Label>
            <Input type="number" min="1" value={bid} onChange={(e) => setBid(e.target.value)} />
            <Label>Days</Label>
            <Input type="number" min="1" max="365" value={days} onChange={(e) => setDays(e.target.value)} />
            <Button className="w-full" type="submit" disabled={submitting}>
              {submitting ? "Sending…" : "Submit"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
