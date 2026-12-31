"use client";

import Link from "next/link";
import { ArrowRight, Bot, CheckCircle2, Lock, Sparkles, Store, TrendingUp, Zap } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />

      {/* Hero — Midnight Navy brand signature with Rawijli Orange CTA */}
      <section className="navy-hero relative overflow-hidden text-white">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 py-16 sm:px-6 sm:py-20 lg:grid-cols-[1.08fr_0.92fr] lg:gap-14 lg:px-8 lg:py-24">
          <div className="animate-fade-up">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3.5 py-1.5 text-xs font-semibold text-white/90 backdrop-blur">
              <span className="h-2 w-2 rounded-full bg-brand-orange shadow-[0_0_12px_rgba(255,89,56,0.8)]" />
              <span>AI copilot + marketplace</span>
            </div>

            <h1 className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-[-0.035em] text-white text-balance sm:text-5xl lg:text-[60px]">
              Read the ads. Make the creatives. Hire the buyer — without handing over Facebook.
            </h1>
            <div className="mt-5 h-1 w-20 rounded-full bg-brand-orange" aria-hidden="true" />

            <p className="mt-5 max-w-xl text-base leading-relaxed text-white/75 sm:text-lg">
              Rawijli is the workspace where Meta and TikTok numbers become a plan, a caption, and a vetted freelancer who
              works <em className="not-italic font-semibold text-white">inside your account</em> with an approval queue. No Business Manager invitations.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button size="lg" asChild>
                <Link href="/register">
                  Enter the workspace <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" className="border-white/20 bg-white/5 text-white hover:bg-white/10 hover:text-white" asChild>
                <Link href="/freelancers">Browse media buyers</Link>
              </Button>
            </div>

          </div>

          {/* Product preview card — real product narrative from brand copy, styled as a clean SaaS window */}
          <div className="relative animate-fade-up">
            <div className="rounded-3xl border border-white/15 bg-white/[0.05] p-4 shadow-2xl backdrop-blur-md sm:p-6">
              <div className="mb-5 flex items-center justify-between gap-3 border-b border-white/10 pb-4">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-orange/15 text-brand-orange">
                    <TrendingUp className="h-4 w-4" />
                  </span>
                  <div>
                    <p className="text-xs font-semibold text-white">Lumina Skincare · last 14 days</p>
                    <p className="text-[11px] text-white/50">Meta · TikTok</p>
                  </div>
                </div>
                <span className="rounded-full bg-emerald-400/15 px-2.5 py-1 text-xs font-bold text-emerald-300 ring-1 ring-inset ring-emerald-400/25">Blended 2.77x</span>
              </div>

              <div className="grid grid-cols-3 gap-3">
                {[
                  ["Spend", "$9,930"],
                  ["ROAS leak", "Brand film 0.30x"],
                  ["Queue", "2 approvals"],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-navy/60 p-3 ring-1 ring-inset ring-white/10 sm:p-3.5">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-white/50">{k}</p>
                    <p className="mt-1.5 font-display text-xs font-bold text-white sm:text-sm">{v}</p>
                  </div>
                ))}
              </div>

              {/* Minimal decorative spend bars */}
              <div className="mt-5 flex h-20 items-end gap-1.5 rounded-xl bg-navy/40 px-3 pt-3 ring-1 ring-inset ring-white/5" aria-hidden="true">
                {[38, 52, 46, 64, 58, 74, 62, 80, 68, 88, 76, 92, 84, 96].map((h, i) => (
                  <div
                    key={i}
                    className={i === 11 ? "flex-1 rounded-t-md bg-brand-orange" : "flex-1 rounded-t-md bg-white/20"}
                    style={{ height: `${h}%` }}
                  />
                ))}
              </div>

              <div className="mt-4 rounded-2xl bg-card p-4 text-card-foreground shadow-card ring-1 ring-border/60">
                <div className="flex items-center gap-2">
                  <span className="grid h-6 w-6 place-items-center rounded-lg bg-primary/15 text-primary-700">
                    <Sparkles className="h-3.5 w-3.5" />
                  </span>
                  <p className="text-xs font-bold text-primary-700">Copilot</p>
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-foreground sm:text-sm">
                  Broad Awareness - Brand Film spent $2,640 at 0.30x. Pause it. Leila already has draft-campaign access -
                  the lookalike is sitting in your approval queue.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Value pillars */}
      <section className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
        <div className="max-w-2xl">
          <Badge>One connected workflow</Badge>
          <h2 className="mt-3 font-display text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-4xl">
            Built for operators who want signal, not dashboards
          </h2>
        </div>

        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {[
            { icon: Bot, num: "01", title: "AI that reads Ads Manager", body: "Ask what is wasting money. Get a 14-day calendar, not a PDF of jargon." },
            { icon: Store, num: "02", title: "Hire into the same screen", body: "Media buyers, editors, designers. Matched to the weak spot in your account." },
            { icon: Lock, num: "03", title: "Grant access, keep the keys", body: "Toggle View / Draft / Schedule. They never see your Facebook password." },
          ].map((f) => (
            <article key={f.title} className="rw-card-interactive rounded-2xl border border-border bg-card p-7 shadow-card">
              <div className="flex items-center justify-between">
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary-700 ring-1 ring-inset ring-primary/15">
                  <f.icon className="h-5 w-5" />
                </span>
                <span className="font-display text-xs font-bold text-muted-foreground/60">{f.num}</span>
              </div>
              <h3 className="mt-6 font-display text-lg font-bold tracking-tight text-foreground">{f.title}</h3>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* Zero-friction workspace access band */}
      <section className="border-y border-border bg-card">
        <div className="mx-auto grid max-w-7xl items-center gap-10 px-4 py-14 sm:px-6 sm:py-16 lg:grid-cols-[1.2fr_1fr] lg:px-8">
          <div>
            <p className="text-xs font-semibold text-primary-700">Permission-safe access</p>
            <h2 className="mt-2 font-display text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-3xl">Zero-friction workspace access</h2>
            <p className="mt-3 max-w-xl text-base leading-relaxed text-muted-foreground">
              Toggle Grant Access. The freelancer switches into Lumina from a dropdown. You still click Approve &amp; Publish
              before a dollar moves.
            </p>
            <div className="mt-6">
              <Button asChild>
                <Link href="/login">
                  Sign in to your workspace <Zap className="h-4 w-4" />
                </Link>
              </Button>
            </div>
          </div>

          <div className="rounded-2xl border border-border bg-background p-6">
            <div className="space-y-3.5">
              {[
                "Owner sets granular permissions per freelancer",
                "Freelancers draft inside the client workspace",
                "Owners approve before spend or publishing",
              ].map((t) => (
                <div key={t} className="flex items-center gap-3 text-sm font-medium text-foreground">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-primary-700" />
                  <span>{t}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <PublicFooter />
    </div>
  );
}
