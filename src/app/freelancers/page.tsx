"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Search, SlidersHorizontal } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { publicService } from "@/services";
import type { FreelancerProfile, Platform, Skill } from "@/shared/types/domain";

const skills: { id: Skill | "all"; label: string }[] = [
  { id: "all", label: "All skills" },
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Design" },
  { id: "video_editing", label: "Video" },
  { id: "copywriting", label: "Copy" },
];

export default function DirectoryPage() {
  const [profiles, setProfiles] = useState<FreelancerProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [skill, setSkill] = useState<Skill | "all">("all");
  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    let alive = true;
    const run = async () => {
      setLoading(true);
      await publicService
        .directory({ skill, platform, q })
        .then((list) => {
          if (alive) setProfiles(list);
        })
        .catch(() => {
          if (alive) setProfiles([]);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [skill, platform, q]);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />

      <section className="mesh border-b border-border/60">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
          <p className="text-xs font-semibold text-primary-700">Vetted talent marketplace</p>
          <h1 className="mt-2 font-display text-3xl font-extrabold tracking-[-0.03em] text-foreground sm:text-4xl">Vetted marketers, already on Rawijli</h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-base">Filter by skill and platform. Sign in as an owner to hire into your workspace.</p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-7xl flex-1 px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-border bg-card p-4 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="me-1 hidden items-center gap-1.5 text-xs font-semibold text-muted-foreground sm:inline-flex">
              <SlidersHorizontal className="h-3.5 w-3.5" /> Skills
            </span>
            {skills.map((s) => (
              <Button key={s.id} size="sm" variant={skill === s.id ? "default" : "outline"} aria-pressed={skill === s.id} onClick={() => setSkill(s.id)}>
                {s.label}
              </Button>
            ))}
          </div>
          <div className="mt-4 flex flex-col gap-3 border-t border-border/70 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={platform === "meta" ? "default" : "outline"} aria-pressed={platform === "meta"} onClick={() => setPlatform(platform === "meta" ? "all" : "meta")}>
                Meta
              </Button>
              <Button size="sm" variant={platform === "tiktok" ? "default" : "outline"} aria-pressed={platform === "tiktok"} onClick={() => setPlatform(platform === "tiktok" ? "all" : "tiktok")}>
                TikTok
              </Button>
            </div>
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input className="ps-10" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search freelancers" />
            </div>
          </div>
        </div>

        {loading && <p className="mt-8 text-sm text-muted-foreground">Loading vetted freelancers.</p>}
        {!loading && profiles.length === 0 && (
          <div className="mt-8 rounded-2xl border border-dashed border-border bg-card p-12 text-center">
            <p className="text-sm text-muted-foreground">No freelancers match these filters yet.</p>
          </div>
        )}

        <div className="mt-8 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {profiles.map((f) => (
            <Card key={f.id} className="rw-card-interactive overflow-hidden p-0">
              <CreativeArt hue={f.portfolio[0]?.hue ?? 260} title={f.portfolio[0]?.title ?? f.name} className="h-32 rounded-none" />
              <CardContent className="p-6 pt-4">
                <div className="flex items-start gap-3">
                  <Avatar src={f.avatar ?? ""} alt={f.name} className="-mt-8 h-14 w-14 ring-4 ring-card" />
                  <div className="min-w-0 pt-1">
                    <p className="font-display font-bold text-foreground">{f.name}</p>
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">{f.headline}</p>
                  </div>
                </div>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {f.platforms.map((p) => (
                    <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                      {p}
                    </Badge>
                  ))}
                  <Badge variant="muted">
                    {f.rating.toFixed(1)} ★ · {f.reviews}
                  </Badge>
                </div>
                <div className="mt-5 flex items-center justify-between border-t border-border pt-4">
                  <div>
                    <p className="font-display text-base font-bold text-foreground">${f.hourlyRate}<span className="text-xs font-medium text-muted-foreground">/hr</span></p>
                  </div>
                  <Button size="sm" variant="outline" asChild>
                    <Link href={`/freelancers/${f.id}`}>View profile</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <PublicFooter />
    </div>
  );
}
