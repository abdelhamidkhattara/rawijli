import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { PublicHeader } from "@/components/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Avatar } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { publicService } from "@/services";
import type { FreelancerProfile, Platform, Skill } from "@/types";

const skills: { id: Skill | "all"; label: string }[] = [
  { id: "all", label: "All skills" },
  { id: "media_buying", label: "Media buying" },
  { id: "graphic_design", label: "Design" },
  { id: "video_editing", label: "Video" },
  { id: "copywriting", label: "Copy" },
];

export function DirectoryPage() {
  const [profiles, setProfiles] = useState<FreelancerProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [skill, setSkill] = useState<Skill | "all">("all");
  const [platform, setPlatform] = useState<Platform | "all">("all");
  const [q, setQ] = useState("");
  useEffect(() => {
    publicService
      .directory()
      .then(setProfiles)
      .catch(() => setProfiles([]))
      .finally(() => setLoading(false));
  }, []);

  const list = useMemo(
    () =>
      profiles
        .filter((f) => f.vetting === "approved")
        .filter((f) => skill === "all" || f.skills.includes(skill))
        .filter((f) => platform === "all" || f.platforms.includes(platform))
        .filter((f) => `${f.name} ${f.headline}`.toLowerCase().includes(q.toLowerCase())),
    [profiles, skill, platform, q],
  );

  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <div className="container py-12">
        <h1 className="font-display text-3xl font-bold">Vetted marketers, already on Rawijli</h1>
        <p className="mt-2 text-muted-foreground">Filter by skill and platform. Sign in as an owner to hire into your workspace.</p>
        <div className="mt-6 flex flex-wrap gap-2">
          {skills.map((s) => (
            <Button key={s.id} size="sm" variant={skill === s.id ? "default" : "outline"} onClick={() => setSkill(s.id)}>
              {s.label}
            </Button>
          ))}
          <Button size="sm" variant={platform === "meta" ? "default" : "outline"} onClick={() => setPlatform(platform === "meta" ? "all" : "meta")}>
            Meta
          </Button>
          <Button size="sm" variant={platform === "tiktok" ? "default" : "outline"} onClick={() => setPlatform(platform === "tiktok" ? "all" : "tiktok")}>
            TikTok
          </Button>
          <Input className="max-w-xs" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {loading && <p className="mt-8 text-sm text-muted-foreground">Loading vetted freelancers…</p>}
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {list.map((f) => (
            <Card key={f.id} className="overflow-hidden">
              <CreativeArt hue={f.portfolio[0]?.hue ?? 260} title={f.portfolio[0]?.title ?? f.name} className="h-28 rounded-none" />
              <CardContent className="pt-4">
                <div className="flex items-start gap-3">
                  <Avatar src={f.avatar ?? ""} alt={f.name} />
                  <div>
                    <p className="font-semibold">{f.name}</p>
                    <p className="text-sm text-muted-foreground">{f.headline}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1">
                  {f.platforms.map((p) => (
                    <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                      {p}
                    </Badge>
                  ))}
                  <Badge variant="muted">{f.rating.toFixed(1)} ★ · {f.reviews}</Badge>
                </div>
                <div className="mt-4 flex items-center justify-between">
                  <p className="text-sm font-medium">${f.hourlyRate}/hr</p>
                  <Button size="sm" asChild>
                    <Link to={`/freelancers/${f.id}`}>View profile</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PublicProfilePage({ id }: { id: string }) {
  const [f, setF] = useState<FreelancerProfile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    publicService
      .profile(id)
      .then(setF)
      .catch(() => setF(null))
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <p className="p-8">Loading profile…</p>;
  if (!f) return <p className="p-8">Not found.</p>;
  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <div className="container max-w-3xl py-12">
        <h1 className="font-display text-3xl font-bold">{f.name}</h1>
        <p className="mt-2 text-muted-foreground">{f.headline}</p>
        <p className="mt-6 text-sm leading-relaxed">{f.bio}</p>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {f.packages.map((p) => (
            <div key={p.name} className="rounded-xl border bg-card p-4">
              <p className="font-semibold">{p.name}</p>
              <p className="text-2xl font-display">${p.price}</p>
              <p className="text-sm text-muted-foreground">{p.detail}</p>
            </div>
          ))}
        </div>
        <Button className="mt-8" asChild>
          <Link to="/login">Sign in to hire</Link>
        </Button>
      </div>
    </div>
  );
}
