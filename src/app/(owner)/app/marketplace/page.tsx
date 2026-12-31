"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Avatar, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { Pagination } from "@/components/pagination";
import { marketplaceService, type DirectorySort } from "@/services";
import { useAuth } from "@/state/auth";
import { useDebounced } from "@/hooks/use-debounced";
import type { FreelancerProfile, Paginated, Platform, Skill } from "@/shared/types/domain";

const skills: { id: Skill | "all"; label: string }[] = [
  { id: "all", label: "All skills" },
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Design" },
  { id: "video_editing", label: "Video" },
  { id: "copywriting", label: "Copy" },
];

const sortOptions: { id: DirectorySort; label: string }[] = [
  { id: "rating", label: "Top rated" },
  { id: "reviews", label: "Most reviews" },
  { id: "rate_desc", label: "Rate: high to low" },
  { id: "rate_asc", label: "Rate: low to high" },
  { id: "newest", label: "Newest" },
];

export default function MarketplacePage() {
  const { user } = useAuth();
  const ws = user?.workspaceId ?? "";
  const [skill, setSkill] = useState<Skill | "all">("all");
  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q, 300);
  const [sort, setSort] = useState<DirectorySort>("rating");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Paginated<FreelancerProfile> | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!ws) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await marketplaceService
        .listFreelancers({ skill, platform, q: debouncedQ, sort, page, perPage: 9 })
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
  }, [ws, skill, platform, debouncedQ, sort, page]);

  if (!user || !ws) return null;

  const list = result?.items ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Hire into this workspace</h1>
        <p className="text-sm text-muted-foreground">Approved freelancers only.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {skills.map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant={skill === s.id ? "default" : "outline"}
            onClick={() => {
              setSkill(s.id);
              setPage(1);
            }}
          >
            {s.label}
          </Button>
        ))}
        <span className="mx-1 h-5 w-px bg-border" />
        {(["all", "meta", "tiktok"] as const).map((p) => (
          <Button
            key={p}
            size="sm"
            variant={platform === p ? "default" : "outline"}
            onClick={() => {
              setPlatform(p);
              setPage(1);
            }}
          >
            {p === "all" ? "All platforms" : p}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="max-w-xs"
          placeholder="Search freelancers"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <Select
          value={sort}
          onValueChange={(v) => {
            setSort(v as DirectorySort);
            setPage(1);
          }}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sortOptions.map((o) => (
              <SelectItem key={o.id} value={o.id}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {loading && list.length === 0 && <p className="text-sm text-muted-foreground">Loading freelancers…</p>}
      {!loading && list.length === 0 && <p className="text-sm text-muted-foreground">No freelancers match these filters yet.</p>}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((f) => (
          <Card key={f.id} className="overflow-hidden">
            <CreativeArt hue={f.portfolio[0]?.hue ?? 260} title={f.portfolio[0]?.title ?? f.name} className="h-28 rounded-none" />
            <CardContent className="pt-4">
              <div className="flex gap-3">
                <Avatar src={f.avatar ?? ""} alt={f.name} />
                <div className="min-w-0">
                  <p className="font-semibold">{f.name}</p>
                  <p className="truncate text-sm text-muted-foreground">{f.headline}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {f.skills.map((s) => (
                  <Badge key={s} variant="muted">
                    {s.replace("_", " ")}
                  </Badge>
                ))}
                {f.platforms.map((p) => (
                  <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                    {p}
                  </Badge>
                ))}
                {f.badges.slice(0, 2).map((b) => (
                  <Badge key={b} variant="accent">
                    {b}
                  </Badge>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between gap-2">
                <span className="text-sm">
                  {f.rating.toFixed(1)} ★ · {f.reviews} · ${f.hourlyRate}/hr
                </span>
                <Button size="sm" asChild>
                  <Link href={`/app/marketplace/${f.id}`}>Profile</Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Pagination meta={result?.meta} onPage={setPage} />
    </div>
  );
}
