"use client";

import { useEffect, useState } from "react";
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
import type { JobBrief, JobStatus, Paginated, Platform, Skill } from "@/shared/types/domain";

type BadgeVariant = "default" | "accent" | "success" | "warning" | "destructive" | "outline" | "muted" | "meta" | "tiktok";

const skillOptions: { id: Skill; label: string }[] = [
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Design" },
  { id: "video_editing", label: "Video" },
  { id: "copywriting", label: "Copy" },
];

const platformOptions: Platform[] = ["meta", "tiktok"];

function statusVariant(s: JobStatus): BadgeVariant {
  return s === "open" ? "success" : s === "reviewing" ? "warning" : s === "closed" ? "muted" : "default";
}

interface BriefForm {
  title: string;
  description: string;
  skills: Skill[];
  platforms: Platform[];
  budget: string;
  durationDays: string;
  aiGenerated: boolean;
}

const emptyForm: BriefForm = {
  title: "",
  description: "",
  skills: [],
  platforms: [],
  budget: "1200",
  durationDays: "14",
  aiGenerated: false,
};

export default function JobsPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [status, setStatus] = useState<JobStatus | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<JobBrief> | null>(null);
  const [loading, setLoading] = useState(true);

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<BriefForm>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await marketplaceService
        .listJobs({ workspaceId: ws, status, q: debouncedQ, page, perPage: 5 })
        .then((res) => {
          if (!alive) return;
          if (res.items.length === 0 && page > 1 && res.meta.totalPages < page) {
            setPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setResult(res);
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

  if (!user || !ws) return null;

  const jobs = result?.items ?? [];

  async function autoDraft() {
    setAiBusy(true);
    try {
      const draft = await marketplaceService.aiDraft(ws);
      setForm({
        title: draft.title,
        description: draft.description,
        skills: draft.skills,
        platforms: draft.platforms,
        budget: String(draft.budget),
        durationDays: String(draft.durationDays),
        aiGenerated: draft.aiGenerated,
      });
      setOpen(true);
      toast.success("AI wrote a brief from account weak spots");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setAiBusy(false);
    }
  }

  function newBrief() {
    setForm(emptyForm);
    setOpen(true);
  }

  function toggleSkill(s: Skill) {
    setForm((f) => ({ ...f, skills: f.skills.includes(s) ? f.skills.filter((x) => x !== s) : [...f.skills, s] }));
  }

  function togglePlatform(p: Platform) {
    setForm((f) => ({ ...f, platforms: f.platforms.includes(p) ? f.platforms.filter((x) => x !== p) : [...f.platforms, p] }));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const title = form.title.trim();
    const description = form.description.trim();
    const budget = Number(form.budget);
    const durationDays = Number(form.durationDays);
    if (!title) {
      toast.error("Title is required.");
      return;
    }
    if (form.skills.length === 0) {
      toast.error("Pick at least one skill.");
      return;
    }
    if (!Number.isFinite(budget) || budget <= 0) {
      toast.error("Budget must be greater than 0.");
      return;
    }
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 365) {
      toast.error("Duration must be between 1 and 365 days.");
      return;
    }
    setSaving(true);
    try {
      await marketplaceService.postJob({
        workspaceId: ws,
        title,
        description: description || null,
        skills: form.skills,
        platforms: form.platforms,
        budget,
        durationDays,
        aiGenerated: form.aiGenerated,
      });
      toast.success("Brief posted");
      setOpen(false);
      setPage(1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(job: JobBrief, next: "open" | "reviewing" | "closed") {
    setBusy(`status-${job.id}`);
    try {
      await marketplaceService.updateJob(job.id, { status: next });
      toast.success(next === "reviewing" ? "Marked as reviewing" : next === "closed" ? "Brief closed" : "Brief reopened");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function hire(jobId: string, freelancerId: string, name?: string) {
    setBusy(`hire-${freelancerId}-${jobId}`);
    try {
      await marketplaceService.hire(jobId, freelancerId);
      toast.success(`Hired ${name ?? "freelancer"} + access granted`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function reviewProposal(id: string, status: "shortlisted" | "declined") {
    setBusy(`proposal-${id}`);
    try {
      await marketplaceService.reviewProposal(id, status);
      toast.success(status === "shortlisted" ? "Proposal shortlisted" : "Proposal declined");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-bold">Job briefs</h1>
        <div className="flex gap-2">
          <Button variant="outline" disabled={aiBusy} onClick={autoDraft}>
            {aiBusy ? "Writing…" : "Auto-write with AI"}
          </Button>
          <Button onClick={newBrief}>New brief</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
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
            setStatus(v as JobStatus | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="reviewing">Reviewing</SelectItem>
            <SelectItem value="hired">Hired</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading && jobs.length === 0 && <p className="text-sm text-muted-foreground">Loading briefs…</p>}
      {!loading && jobs.length === 0 && <p className="text-sm text-muted-foreground">No briefs match these filters.</p>}

      {jobs.map((j) => {
        const proposals = db.proposals.filter((p) => p.jobId === j.id);
        return (
          <Card key={j.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{j.title}</CardTitle>
                  {j.description && <p className="mt-1 text-sm text-muted-foreground">{j.description}</p>}
                </div>
                <Badge variant={statusVariant(j.status)}>{j.status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>Budget ${j.budget}</span>
                <span className="text-muted-foreground">·</span>
                <span>{j.durationDays ?? 14} days</span>
                {j.aiGenerated && <Badge variant="accent">AI brief</Badge>}
                {j.skills.map((s) => (
                  <Badge key={s} variant="muted">
                    {s.replace("_", " ")}
                  </Badge>
                ))}
                {(j.platforms ?? []).map((p) => (
                  <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                    {p}
                  </Badge>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                {j.status === "open" && (
                  <>
                    <Button size="sm" variant="outline" disabled={busy === `status-${j.id}`} onClick={() => changeStatus(j, "reviewing")}>
                      Mark reviewing
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy === `status-${j.id}`} onClick={() => changeStatus(j, "closed")}>
                      Close brief
                    </Button>
                  </>
                )}
                {j.status === "reviewing" && (
                  <>
                    <Button size="sm" variant="outline" disabled={busy === `status-${j.id}`} onClick={() => changeStatus(j, "open")}>
                      Reopen
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy === `status-${j.id}`} onClick={() => changeStatus(j, "closed")}>
                      Close brief
                    </Button>
                  </>
                )}
                {j.status === "closed" && (
                  <Button size="sm" variant="outline" disabled={busy === `status-${j.id}`} onClick={() => changeStatus(j, "open")}>
                    Reopen brief
                  </Button>
                )}
              </div>
              {proposals.map((p) => {
                const fl = db.freelancers.find((f) => f.id === p.freelancerId);
                return (
                  <div key={p.id} className="rounded-lg border p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium">
                        {fl?.name ?? "Freelancer"} · ${p.bid} · {p.days} days
                      </p>
                      <Badge variant={p.status === "accepted" ? "success" : p.status === "shortlisted" ? "accent" : p.status === "declined" ? "muted" : "default"}>
                        {p.status}
                      </Badge>
                    </div>
                    {p.cover && <p className="text-muted-foreground">{p.cover}</p>}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {(j.status === "open" || j.status === "reviewing") && (
                        <Button
                          size="sm"
                          disabled={busy === `hire-${p.freelancerId}-${j.id}`}
                          onClick={() => hire(j.id, p.freelancerId, fl?.name)}
                        >
                          Hire & grant access
                        </Button>
                      )}
                      {(j.status === "open" || j.status === "reviewing") && p.status !== "shortlisted" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === `proposal-${p.id}`}
                          onClick={() => reviewProposal(p.id, "shortlisted")}
                        >
                          Shortlist
                        </Button>
                      )}
                      {(j.status === "open" || j.status === "reviewing") && p.status !== "declined" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy === `proposal-${p.id}`}
                          onClick={() => reviewProposal(p.id, "declined")}
                        >
                          Decline proposal
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );
      })}

      <Pagination meta={result?.meta} onPage={setPage} />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogTitle>Post a brief</DialogTitle>
          <form className="mt-3 space-y-3" onSubmit={submit}>
            <div className="space-y-1">
              <Label>Title</Label>
              <Input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Description</Label>
              <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Skills</Label>
              <div className="flex flex-wrap gap-2">
                {skillOptions.map((s) => {
                  const active = form.skills.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggleSkill(s.id)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${active ? "border-primary bg-primary/10 text-primary-700" : "hover:bg-muted"}`}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="space-y-1">
              <Label>Platforms</Label>
              <div className="flex flex-wrap gap-2">
                {platformOptions.map((p) => {
                  const active = form.platforms.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => togglePlatform(p)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium ${active ? "border-primary bg-primary/10 text-primary-700" : "hover:bg-muted"}`}
                    >
                      {p === "meta" ? "Meta" : "TikTok"}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Budget (USD)</Label>
                <Input type="number" min="1" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label>Duration (days)</Label>
                <Input
                  type="number"
                  min="1"
                  max="365"
                  value={form.durationDays}
                  onChange={(e) => setForm({ ...form, durationDays: e.target.value })}
                />
              </div>
            </div>
            <Button type="submit" className="w-full" disabled={saving}>
              {saving ? "Publishing…" : "Publish"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
