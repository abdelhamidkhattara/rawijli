"use client";

import Link from "next/link";
import { ArrowRight, Check, ShieldCheck, Sparkles, Users } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const tiers = [
  { name: "Starter", price: "$49", plan: "starter", tagline: "For focused brands getting structured", points: ["1 workspace", "200 AI credits / mo", "1 freelancer seat", "Meta + TikTok connections"] },
  { name: "Growth", price: "$149", plan: "growth", tagline: "For scaling teams and approval workflows", points: ["Unlimited campaigns", "600 AI credits", "5 freelancer seats", "Approval queue + reports"], featured: true },
  { name: "Scale", price: "$399", plan: "scale", tagline: "For multi-brand operators at volume", points: ["2,000 AI credits", "Unlimited seats", "Priority vetting", "White-glove onboarding"] },
];

export default function PricingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />

      <section className="mesh border-b border-border/60">
        <div className="mx-auto max-w-7xl px-4 py-14 text-center sm:px-6 sm:py-20 lg:px-8">
          <Badge>Simple plans</Badge>
          <h1 className="mt-4 font-display text-3xl font-extrabold tracking-[-0.035em] text-foreground text-balance sm:text-5xl">
            Pricing for operators, not agencies
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground sm:text-lg">
            Freelancers join free (we take a marketplace cut on contracts). Owners pay for the copilot, connections, and
            workspace seats.
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-7xl flex-1 px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid items-stretch gap-6 md:grid-cols-3">
          {tiers.map((t) => {
            const featured = Boolean(t.featured);
            return (
              <Card
                key={t.name}
                className={cn(
                  "relative flex flex-col overflow-hidden rounded-3xl p-0 transition-transform duration-200",
                  featured
                    ? "bg-navy text-white shadow-pop ring-1 ring-navy lg:-translate-y-2"
                    : "bg-card text-card-foreground shadow-card hover:-translate-y-0.5",
                )}
              >
                {featured && (
                  <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-7 py-3.5">
                    <span className="text-xs font-semibold text-white/80">Most popular</span>
                    <Badge variant="accent" className="text-[10px]">
                      <Sparkles className="h-3 w-3" /> Recommended
                    </Badge>
                  </div>
                )}
                <CardHeader className={cn("p-7", featured && "pt-6")}>
                  <CardTitle className={cn("font-display text-lg font-bold", featured && "text-white")}>{t.name}</CardTitle>
                  <p className={cn("text-xs", featured ? "text-white/65" : "text-muted-foreground")}>{t.tagline}</p>
                  <div className="mt-5 flex items-baseline gap-1.5">
                    <span className={cn("font-display text-5xl font-extrabold tracking-tight", featured ? "text-white" : "text-foreground")}>
                      {t.price}
                    </span>
                    <span className={cn("text-sm font-medium", featured ? "text-white/60" : "text-muted-foreground")}> / mo</span>
                  </div>
                </CardHeader>

                <CardContent className="flex flex-1 flex-col p-7 pt-0">
                  <div className={cn("mb-6 h-px w-full", featured ? "bg-white/10" : "bg-border")} />
                  <ul className="flex-1 space-y-3.5 text-sm">
                    {t.points.map((p) => (
                      <li key={p} className="flex items-start gap-2.5">
                        <span className={cn("mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full", featured ? "bg-brand-orange/20 text-brand-orange" : "bg-primary/10 text-primary-700")}>
                          <Check className="h-3 w-3" />
                        </span>
                        <span className={featured ? "text-white/85" : "text-foreground/85"}>{p}</span>
                      </li>
                    ))}
                  </ul>
                  <Button
                    className="mt-8 w-full"
                    size="lg"
                    variant={featured ? "default" : "outline"}
                    asChild
                  >
                    <Link href={`/register?plan=${t.plan}`}>
                      Start as owner <ArrowRight className="h-4 w-4" />
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>

        <div className="mt-14 grid gap-4 rounded-2xl border border-border bg-card p-6 sm:grid-cols-3 sm:p-7">
          {[
            { icon: Users, title: "Freelancers join free", body: "A marketplace commission applies only when you earn on contracts." },
            { icon: ShieldCheck, title: "Transparent billing records", body: "Every plan change and escrow intent is recorded in a clear ledger." },
            { icon: Sparkles, title: "AI credits per seat", body: "Clear monthly credit limits per plan — tracked transparently per user." },
          ].map((item) => (
            <div key={item.title} className="flex items-start gap-3.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-muted text-foreground ring-1 ring-border/60">
                <item.icon className="h-4 w-4" />
              </span>
              <div>
                <p className="text-sm font-semibold text-foreground">{item.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <PublicFooter />
    </div>
  );
}
