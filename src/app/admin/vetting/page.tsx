"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { Pagination } from "@/components/pagination";
import { adminService } from "@/services";
import { useDb } from "@/hooks/use-db";
import { useDebounced } from "@/hooks/use-debounced";
import type { FreelancerProfile, Paginated } from "@/shared/types/domain";

export default function AdminVettingPage() {
  const db = useDb();
  const [vetting, setVetting] = useState("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<FreelancerProfile> | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      setLoading(true);
      await adminService
        .listFreelancers({ vetting, q: debouncedQ, page, perPage: 10 })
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
  }, [vetting, debouncedQ, page, db]);

  function decide(id: string, decision: "approved" | "rejected") {
    setBusy(id);
    adminService
      .vet(id, decision)
      .then(() => toast.success(decision === "approved" ? "Approved" : "Rejected"))
      .catch((err) => toast.error((err as Error).message))
      .finally(() => setBusy(null));
  }

  const rows = result?.items ?? [];

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Freelancer vetting</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-full sm:max-w-xs"
          placeholder="Search freelancers"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={vetting}
          onValueChange={(v) => {
            setVetting(v);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="pending">pending</SelectItem>
            <SelectItem value="approved">approved</SelectItem>
            <SelectItem value="rejected">rejected</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading && rows.length === 0 && <p className="text-sm text-muted-foreground">Loading vetting queue…</p>}
      {!loading && rows.length === 0 && <p className="text-sm text-muted-foreground">No freelancers match these filters.</p>}

      {rows.map((f) => (
        <Card key={f.id}>
          <CardHeader className="flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>{f.name}</CardTitle>
              <p className="text-sm text-muted-foreground">{f.headline}</p>
              {f.vettingReason && <p className="mt-1 text-xs text-muted-foreground">Note: {f.vettingReason}</p>}
            </div>
            <Badge variant={f.vetting === "approved" ? "success" : f.vetting === "pending" ? "warning" : "destructive"}>{f.vetting}</Badge>
          </CardHeader>
          {f.vetting === "pending" && (
            <CardContent className="flex gap-2">
              <Button disabled={busy === f.id} onClick={() => decide(f.id, "approved")}>
                Approve
              </Button>
              <Button variant="outline" disabled={busy === f.id} onClick={() => decide(f.id, "rejected")}>
                Reject
              </Button>
            </CardContent>
          )}
        </Card>
      ))}

      <Pagination meta={result?.meta} onPage={setPage} />
    </div>
  );
}
