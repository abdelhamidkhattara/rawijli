"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { approvalService, deliverableService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import { when } from "@/lib/format";
import type { Approval, Deliverable, Paginated } from "@/shared/types/domain";

type BadgeVariant = "default" | "accent" | "success" | "warning" | "destructive" | "outline" | "muted" | "meta" | "tiktok";

const approvalTypes: Approval["type"][] = ["new_campaign", "budget_change", "schedule_post"];
const approvalStatuses: Approval["status"][] = ["pending", "approved", "rejected"];
const deliverableStatuses: Deliverable["status"][] = ["submitted", "revision", "approved"];

function approvalStatusVariant(s: Approval["status"]): BadgeVariant {
  return s === "pending" ? "warning" : s === "approved" ? "success" : "destructive";
}

function deliverableStatusVariant(s: Deliverable["status"]): BadgeVariant {
  return s === "approved" ? "success" : s === "revision" ? "warning" : "default";
}

export default function ApprovalsPage() {
  const { user } = useAuth();
  const db = useDb();
  const ws = user?.workspaceId ?? "";

  const [aStatus, setAStatus] = useState<Approval["status"] | "all">("all");
  const [aType, setAType] = useState<Approval["type"] | "all">("all");
  const [aQ, setAQ] = useState("");
  const debouncedAQ = useDebounced(aQ, 300);
  const [aPage, setAPage] = useState(1);
  const [aResult, setAResult] = useState<Paginated<Approval> | null>(null);
  const [aLoading, setALoading] = useState(true);

  const [dStatus, setDStatus] = useState<Deliverable["status"] | "all">("all");
  const [dQ, setDQ] = useState("");
  const debouncedDQ = useDebounced(dQ, 300);
  const [dPage, setDPage] = useState(1);
  const [dResult, setDResult] = useState<Paginated<Deliverable> | null>(null);
  const [dLoading, setDLoading] = useState(true);

  const [busy, setBusy] = useState<string | null>(null);
  const [revisionFor, setRevisionFor] = useState<Deliverable | null>(null);
  const [revisionNote, setRevisionNote] = useState("");
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setALoading(true);
      await approvalService
        .listPaged({ workspaceId: ws, status: aStatus, type: aType, q: debouncedAQ, page: aPage, perPage: 10 })
        .then((res) => {
          if (!alive) return;
          if (res.items.length === 0 && aPage > 1 && res.meta.totalPages < aPage) {
            setAPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setAResult(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setALoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [ws, aStatus, aType, debouncedAQ, aPage, db]);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setDLoading(true);
      await deliverableService
        .query({ workspaceId: ws, status: dStatus, q: debouncedDQ, page: dPage, perPage: 5 })
        .then((res) => {
          if (!alive) return;
          if (res.items.length === 0 && dPage > 1 && res.meta.totalPages < dPage) {
            setDPage(Math.max(1, res.meta.totalPages));
            return;
          }
          setDResult(res);
        })
        .catch((err) => {
          if (alive) toast.error((err as Error).message);
        })
        .finally(() => {
          if (alive) setDLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [ws, dStatus, debouncedDQ, dPage, db]);

  if (!user || !ws) return null;

  const approvals = aResult?.items ?? [];
  const deliverables = dResult?.items ?? [];

  async function decide(a: Approval, decision: "approved" | "rejected") {
    setBusy(`approval-${a.id}`);
    try {
      await approvalService.decide(a.id, decision);
      toast.success(decision === "approved" ? "Approved & published" : "Rejected");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function acceptDeliverable(d: Deliverable) {
    setBusy(`review-${d.id}`);
    try {
      await deliverableService.review(d.id, "approved");
      toast.success("Deliverable accepted");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submitRevision(e: React.FormEvent) {
    e.preventDefault();
    if (!revisionFor) return;
    const note = revisionNote.trim();
    setBusy(`review-${revisionFor.id}`);
    try {
      await deliverableService.review(revisionFor.id, "revision", note || undefined);
      toast.success("Revision requested");
      setRevisionFor(null);
      setRevisionNote("");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function addComment(e: React.FormEvent, d: Deliverable) {
    e.preventDefault();
    const body = (commentDrafts[d.id] ?? "").trim();
    if (!body) {
      toast.error("Write a comment first.");
      return;
    }
    setBusy(`comment-${d.id}`);
    try {
      await deliverableService.comment(d.id, body);
      setCommentDrafts((prev) => ({ ...prev, [d.id]: "" }));
      toast.success("Comment added");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="font-display text-2xl font-bold">Approval queue</h1>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search approvals"
          value={aQ}
          onChange={(e) => {
            setAQ(e.target.value);
            setAPage(1);
          }}
        />
        <Select
          value={aStatus}
          onValueChange={(v) => {
            setAStatus(v as Approval["status"] | "all");
            setAPage(1);
          }}
        >
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {approvalStatuses.map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={aType}
          onValueChange={(v) => {
            setAType(v as Approval["type"] | "all");
            setAPage(1);
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            {approvalTypes.map((t) => (
              <SelectItem key={t} value={t}>
                {t.replace("_", " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {aLoading && approvals.length === 0 && <p className="text-sm text-muted-foreground">Loading approvals…</p>}
      {!aLoading && approvals.length === 0 && <p className="text-sm text-muted-foreground">No approvals match these filters.</p>}

      {approvals.map((a) => {
        const f = db.freelancers.find((x) => x.id === a.freelancerId);
        return (
          <Card key={a.id}>
            <CardHeader className="flex-row items-start justify-between">
              <div>
                <CardTitle>{a.title}</CardTitle>
                {a.summary && <p className="mt-1 text-sm text-muted-foreground">{a.summary}</p>}
                <p className="mt-2 text-xs text-muted-foreground">
                  {f?.name ?? (a.freelancerId ? "Freelancer" : "Workspace")} · {a.type.replace("_", " ")} · {when(a.createdAt)}
                </p>
              </div>
              <Badge variant={approvalStatusVariant(a.status)}>{a.status}</Badge>
            </CardHeader>
            {a.status === "pending" && (
              <CardContent className="flex gap-2">
                <Button disabled={busy === `approval-${a.id}`} onClick={() => decide(a, "approved")}>
                  Approve &amp; Publish
                </Button>
                <Button variant="outline" disabled={busy === `approval-${a.id}`} onClick={() => decide(a, "rejected")}>
                  Reject
                </Button>
              </CardContent>
            )}
          </Card>
        );
      })}
      <Pagination meta={aResult?.meta} onPage={setAPage} />

      <h2 className="font-display text-xl font-semibold">Deliverables</h2>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search deliverables"
          value={dQ}
          onChange={(e) => {
            setDQ(e.target.value);
            setDPage(1);
          }}
        />
        <Select
          value={dStatus}
          onValueChange={(v) => {
            setDStatus(v as Deliverable["status"] | "all");
            setDPage(1);
          }}
        >
          <SelectTrigger className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {deliverableStatuses.map((s) => (
              <SelectItem key={s} value={s}>
                {s === "revision" ? "Revision requested" : s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {dLoading && deliverables.length === 0 && <p className="text-sm text-muted-foreground">Loading deliverables…</p>}
      {!dLoading && deliverables.length === 0 && <p className="text-sm text-muted-foreground">No deliverables match these filters.</p>}

      {deliverables.map((d) => {
        const f = db.freelancers.find((x) => x.id === d.freelancerId);
        return (
          <Card key={d.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{d.title}</CardTitle>
                  {d.notes && <p className="mt-1 text-sm text-muted-foreground">{d.notes}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge variant="outline">v{d.currentVersion}</Badge>
                  <Badge variant={deliverableStatusVariant(d.status)}>{d.status === "revision" ? "revision requested" : d.status}</Badge>
                </div>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {f?.name ?? (d.freelancerId ? "Freelancer" : "Workspace")} · submitted {when(d.submittedAt)}
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              {d.versions.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Versions</p>
                  {d.versions.map((v) => (
                    <div key={v.id} className="rounded-lg border p-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={v.version === d.currentVersion ? "default" : "muted"}>v{v.version}</Badge>
                        <span className="text-muted-foreground">{when(v.createdAt)}</span>
                        {v.link && (
                          <a href={v.link} target="_blank" rel="noreferrer" className="text-primary underline">
                            Link
                          </a>
                        )}
                        {v.filePath && (
                          <a href={v.filePath} target="_blank" rel="noreferrer" className="text-primary underline">
                            File
                          </a>
                        )}
                      </div>
                      {v.notes && <p className="mt-1 text-muted-foreground">{v.notes}</p>}
                    </div>
                  ))}
                </div>
              )}

              {d.comments.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase text-muted-foreground">Comments</p>
                  {d.comments.map((c) => {
                    const author = db.users.find((u) => u.id === c.userId);
                    return (
                      <div key={c.id} className="rounded-lg bg-muted/50 px-3 py-2 text-xs">
                        <p className="font-medium">
                          {author?.name ?? "User"} <span className="font-normal text-muted-foreground">· {when(c.createdAt)}</span>
                        </p>
                        <p className="mt-1">{c.body}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              {d.status === "submitted" && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={busy === `review-${d.id}`} onClick={() => acceptDeliverable(d)}>
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === `review-${d.id}`}
                    onClick={() => {
                      setRevisionFor(d);
                      setRevisionNote("");
                    }}
                  >
                    Request revision
                  </Button>
                </div>
              )}

              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => addComment(e, d)}>
                <Input
                  className="min-w-[200px] flex-1"
                  placeholder="Add a comment"
                  value={commentDrafts[d.id] ?? ""}
                  onChange={(e) => setCommentDrafts((prev) => ({ ...prev, [d.id]: e.target.value }))}
                />
                <Button type="submit" size="sm" variant="outline" disabled={busy === `comment-${d.id}`}>
                  Comment
                </Button>
              </form>
            </CardContent>
          </Card>
        );
      })}
      <Pagination meta={dResult?.meta} onPage={setDPage} />

      <Dialog
        open={!!revisionFor}
        onOpenChange={(v) => {
          if (!v) {
            setRevisionFor(null);
            setRevisionNote("");
          }
        }}
      >
        <DialogContent>
          <DialogTitle>Request revision</DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">{revisionFor?.title}</p>
          <form className="mt-4 space-y-3" onSubmit={submitRevision}>
            <div className="space-y-1">
              <Label>What should be revised?</Label>
              <Textarea
                className="min-h-[96px]"
                value={revisionNote}
                onChange={(e) => setRevisionNote(e.target.value)}
                placeholder="Describe the changes needed"
              />
            </div>
            <Button type="submit" className="w-full" disabled={revisionFor ? busy === `review-${revisionFor.id}` : false}>
              Send revision request
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
