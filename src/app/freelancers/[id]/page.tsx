"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, BadgeCheck, Star } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { publicService } from "@/services";
import type { FreelancerProfile } from "@/shared/types/domain";

function PublicProfileContent() {
  const params = useParams<{ id: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  const [f, setF] = useState<FreelancerProfile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    const run = async () => {
      setLoading(true);
      await publicService
        .profile(id)
        .then((profile) => {
          if (alive) setF(profile);
        })
        .catch(() => {
          if (alive) setF(null);
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    };
    void run();
    return () => {
      alive = false;
    };
  }, [id]);

  if (loading) {
    return (
      <div className="min-h-screen bg-background">
        <PublicHeader />
        <p className="p-8 text-sm text-muted-foreground">Loading profile.</p>
      </div>
    );
  }
  if (!f) {
    return (
      <div className="min-h-screen bg-background">
        <PublicHeader />
        <div className="mx-auto max-w-3xl px-4 py-12">
          <h1 className="font-display text-3xl font-bold">Profile not found</h1>
          <p className="mt-2 text-muted-foreground">This freelancer is not publicly listed.</p>
          <Button className="mt-6" variant="outline" asChild>
            <Link href="/freelancers">Back to directory</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />

      <section className="navy-hero border-b border-navy/20">
        <div className="mx-auto max-w-5xl px-4 py-10 text-white sm:px-6 lg:px-8">
          <Link href="/freelancers" className="inline-flex items-center gap-1.5 text-xs font-medium text-white/65 transition-colors hover:text-white">
            <ArrowLeft className="h-3.5 w-3.5 rtl:rotate-180" /> Back to directory
          </Link>
          <div className="mt-6 flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            <Avatar src={f.avatar ?? ""} alt={f.name} className="h-20 w-20 text-xl ring-4 ring-white/15" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-display text-3xl font-extrabold tracking-tight text-white sm:text-4xl">{f.name}</h1>
                {f.verified && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                    <BadgeCheck className="h-3.5 w-3.5" /> Verified
                  </span>
                )}
              </div>
              <p className="mt-2 text-base text-white/80">{f.headline}</p>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-white/65">
                <span className="font-semibold text-white">${f.hourlyRate}/hr</span>
                {f.location ? <span>· {f.location}</span> : null}
                {f.availability ? <span>· {f.availability}</span> : null}
                <span>· {f.completedJobs} jobs completed</span>
                <span className="inline-flex items-center gap-1 text-amber-300">
                  · <Star className="h-3.5 w-3.5 fill-current" /> {f.rating.toFixed(1)} ({f.reviews} reviews)
                </span>
              </p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-1.5">
            {f.badges.map((b) => (
              <Badge key={b} variant="accent">{b}</Badge>
            ))}
            {f.platforms.map((p) => (
              <Badge key={p} variant={p === "meta" ? "meta" : "tiktok"}>
                {p}
              </Badge>
            ))}
            {f.skills.map((s) => (
              <Badge key={s} variant="outline" className="border-white/20 bg-white/5 text-white">
                {s.replace(/_/g, " ")}
              </Badge>
            ))}
          </div>
        </div>
      </section>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-border bg-card p-6 shadow-card sm:p-7">
          <h2 className="font-display text-lg font-bold text-foreground">About</h2>
          <p className="mt-3 text-sm leading-7 text-foreground/85">{f.bio}</p>
          <div className="mt-6">
            <Button size="lg" asChild>
              <Link href="/login">Sign in to hire</Link>
            </Button>
          </div>
        </div>

        {f.portfolio.length > 0 && (
          <section className="mt-10">
            <h2 className="font-display text-xl font-bold text-foreground">Portfolio</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {f.portfolio.map((p) => (
                <div key={p.id} className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                  {p.path && p.kind === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.path} alt={p.title} className="h-44 w-full object-cover" />
                  ) : (
                    <CreativeArt hue={p.hue} title={p.title} className="h-44 rounded-none" />
                  )}
                  <div className="p-4">
                    <p className="text-sm font-semibold text-foreground">{p.title}</p>
                    {p.caption && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{p.caption}</p>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {f.packages.length > 0 && (
          <section className="mt-10">
            <h2 className="font-display text-xl font-bold text-foreground">Packages</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {f.packages.map((p) => (
                <div key={p.id ?? p.name} className="rounded-2xl border border-border bg-card p-6 shadow-xs">
                  <p className="font-semibold text-foreground">{p.name}</p>
                  <p className="mt-2 font-display text-3xl font-extrabold text-foreground">${p.price}</p>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{p.detail}</p>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      <PublicFooter />
    </div>
  );
}

export default function PublicProfilePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background">
          <PublicHeader />
          <p className="p-8 text-sm text-muted-foreground">Loading profile.</p>
        </div>
      }
    >
      <PublicProfileContent />
    </Suspense>
  );
}
