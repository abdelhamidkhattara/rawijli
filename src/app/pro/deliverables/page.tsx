"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Input, Textarea } from "@/components/ui/input";
import { Pagination } from "@/components/pagination";
import { deliverableService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import type { Deliverable, Paginated } from "@/shared/types/domain";

function DeliverableCard({ d, busyKey, setBusyKey }: { d: Deliverable; busyKey: string | null; setBusyKey: (v: string | null) => void }) {
  const [comment, setComment] = useState("");
  const [resubmit, setResubmit] = useState(false);
  const [notes, setNotes] = useState("");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);

  async function sendResubmit() {
    setBusyKey(`resubmit-${d.id}`);
    try {
      await deliverableService.resubmit(d.id, {
        notes,
        link: link || undefined,
        file: file ?? undefined,
      });
      toast.success("Resubmitted");
      setResubmit(false);
      setNotes("");
      setLink("");
      setFile(null);
      setFileKey((k) => k + 1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  }

  async function postComment() {
    if (!comment.trim()) return;
    setBusyKey(`comment-${d.id}`);
    try {
      await deliverableService.comment(d.id, comment.trim());
      toast.success("Comment added");
      setComment("");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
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
              <div key={v.id} className="rounded-md border px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span>v{v.version}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    {v.link && (
                      <a href={v.link} target="_blank" rel="noreferrer" className="text-primary underline">
                        Link
                      </a>
                    )}
                    {v.filePath && (
                      <a href={v.filePath} target="_blank" rel="noreferrer" className="text-primary underline">
                        Download
                      </a>
                    )}
                    <span>{v.filePath || v.link ? (v.link ? "Link provided" : "File attached") : "Notes only"}</span>
                  </span>
                </div>
                {v.notes && <p className="mt-1 text-xs text-muted-foreground">{v.notes}</p>}
              </div>
            ))}
          </div>
        )}

        {d.comments.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Comments</p>
            {d.comments.map((c) => (
              <p key={c.id} className="rounded-md bg-muted px-3 py-2 text-sm">
                {c.body}
              </p>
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
            <Input key={fileKey} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="flex gap-2">
              <Button size="sm" disabled={busyKey === `resubmit-${d.id}`} onClick={sendResubmit}>
                Send
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setResubmit(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            postComment();
          }}
        >
          <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment" />
          <Button type="submit" size="sm" variant="outline" disabled={!comment.trim() || busyKey === `comment-${d.id}`}>
            Post
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export default function FreelancerDeliverablesPage() {
  const { user } = useAuth();
  const db = useDb();
  const fid = user?.freelancerId ?? "";
  const [ctSel, setCtSel] = useState("");
  const [title, setTitle] = useState("Weekly performance report");
  const [notes, setNotes] = useState("ROAS by campaign, pause recommendation, next tests.");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const [status, setStatus] = useState<Deliverable["status"] | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<Deliverable> | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (!fid) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await deliverableService
        .query({ status, q: debouncedQ, page, perPage: 6 })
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
  }, [fid, status, debouncedQ, page, db]);

  if (!user || user.role !== "freelancer") return null;

  const activeContracts = db.contracts.filter((c) => c.freelancerId === fid && c.status === "active");
  const selectedContractId = activeContracts.some((c) => c.id === ctSel) ? ctSel : activeContracts[0]?.id ?? "";
  const ct = activeContracts.find((c) => c.id === selectedContractId) ?? null;
  const rows = result?.items ?? [];

  async function submitDeliverable(e: React.FormEvent) {
    e.preventDefault();
    if (!ct) return;
    if (!title.trim()) {
      toast.error("Title is required.");
      return;
    }
    setBusyKey("submit-new");
    try {
      await deliverableService.submit(ct.id, title.trim(), notes, file ?? undefined, link || undefined);
      toast.success("Submitted for client review");
      setTitle("Weekly performance report");
      setNotes("ROAS by campaign, pause recommendation, next tests.");
      setLink("");
      setFile(null);
      setFileKey((k) => k + 1);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Deliverables &amp; reports</h1>

      {ct ? (
        <Card>
          <CardHeader>
            <CardTitle>Submit to {db.workspaces.find((w) => w.id === ct.workspaceId)?.name ?? "client"}</CardTitle>
          </CardHeader>
          <form className="space-y-3" onSubmit={submitDeliverable}>
            <CardContent className="space-y-3 p-0">
              <div className="space-y-3 px-6 pb-2">
                {activeContracts.length > 1 && (
                  <Select value={selectedContractId} onValueChange={setCtSel}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {activeContracts.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {c.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Deliverable title" />
                <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes" />
                <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="Link (optional)" />
                <Input key={fileKey} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                <Button type="submit" disabled={busyKey === "submit-new"}>
                  {busyKey === "submit-new" ? "Submitting…" : "Submit"}
                </Button>
              </div>
            </CardContent>
          </form>
        </Card>
      ) : (
        <Card>
          <CardContent className="pt-5 text-sm text-muted-foreground">
            You don&apos;t have an active contract to submit deliverables against yet. Contracts appear here once a client hires you.
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-2">
        <Input
          className="w-full sm:max-w-xs"
          placeholder="Search deliverables"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as Deliverable["status"] | "all");
            setPage(1);
          }}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="submitted">submitted</SelectItem>
            <SelectItem value="revision">Revision requested</SelectItem>
            <SelectItem value="approved">approved</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading && rows.length === 0 && <p className="text-sm text-muted-foreground">Loading deliverables…</p>}
      {!loading && rows.length === 0 && <p className="text-sm text-muted-foreground">No deliverables match these filters.</p>}

      {rows.map((d) => (
        <DeliverableCard key={d.id} d={d} busyKey={busyKey} setBusyKey={setBusyKey} />
      ))}

      <Pagination meta={result?.meta} onPage={setPage} />
    </div>
  );
}
