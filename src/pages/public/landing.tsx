import { Link } from "react-router-dom";
import { ArrowRight, Bot, Lock, Store, Zap } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export function LandingPage() {
  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <section className="relative overflow-hidden mesh">
        <div className="container grid gap-12 py-16 lg:grid-cols-2 lg:py-24">
          <div className="animate-fade-up">
            <Badge>AI copilot + marketplace</Badge>
            <h1 className="mt-4 font-display text-4xl font-extrabold tracking-tight text-balance md:text-5xl lg:text-6xl">
              Read the ads. Make the creatives. Hire the buyer — without handing over Facebook.
            </h1>
            <p className="mt-5 max-w-xl text-lg text-muted-foreground">
              Rawijli is the workspace where Meta and TikTok numbers become a plan, a caption, and a vetted freelancer who
              works <em>inside your account</em> with an approval queue. No Business Manager invitations.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button size="lg" asChild>
                <Link to="/register">
                  Enter the workspace <ArrowRight className="h-4 w-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link to="/freelancers">Browse media buyers</Link>
              </Button>
            </div>
            <p className="mt-6 text-xs text-muted-foreground">
              Demo logins: owner@rawijli.com · freelancer@rawijli.com · admin@rawijli.com — password: password
            </p>
          </div>
          <div className="relative animate-fade-up">
            <div className="rounded-2xl border bg-card p-4 shadow-pop">
              <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
                <span>Lumina Skincare · last 14 days</span>
                <span className="text-success font-semibold">Blended 2.77x</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  ["Spend", "$9,930"],
                  ["ROAS leak", "Brand film 0.30x"],
                  ["Queue", "2 approvals"],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-lg bg-muted p-3">
                    <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</p>
                    <p className="mt-1 font-display text-sm font-semibold">{v}</p>
                  </div>
                ))}
              </div>
              <div className="mt-4 rounded-xl border bg-gradient-to-br from-primary-50 to-white p-4">
                <p className="text-xs font-semibold text-primary-700">Copilot</p>
                <p className="mt-2 text-sm">
                  Broad Awareness — Brand Film spent $2,640 at 0.30x. Pause it. Leila already has draft-campaign access —
                  the lookalike is sitting in your approval queue.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
      <section className="container grid gap-6 py-16 md:grid-cols-3">
        {[
          { icon: Bot, title: "AI that reads Ads Manager", body: "Ask what is wasting money. Get a 14-day calendar, not a PDF of jargon." },
          { icon: Store, title: "Hire into the same screen", body: "Media buyers, editors, designers. Matched to the weak spot in your account." },
          { icon: Lock, title: "Grant access, keep the keys", body: "Toggle View / Draft / Schedule. They never see your Facebook password." },
        ].map((f) => (
          <div key={f.title} className="rounded-2xl border bg-card p-6 shadow-card">
            <f.icon className="h-5 w-5 text-primary" />
            <h3 className="mt-4 font-display text-lg font-semibold">{f.title}</h3>
            <p className="mt-2 text-sm text-muted-foreground">{f.body}</p>
          </div>
        ))}
      </section>
      <section className="border-y bg-card">
        <div className="container flex flex-col items-start justify-between gap-6 py-14 md:flex-row md:items-center">
          <div>
            <h2 className="font-display text-2xl font-bold">Zero-friction workspace access</h2>
            <p className="mt-2 max-w-xl text-muted-foreground">
              Toggle Grant Access. The freelancer switches into Lumina from a dropdown. You still click Approve & Publish
              before a dollar moves.
            </p>
          </div>
          <Button asChild>
            <Link to="/login">
              Try the seeded account <Zap className="h-4 w-4" />
            </Link>
          </Button>
        </div>
      </section>
      <footer className="container py-10 text-sm text-muted-foreground">© {new Date().getFullYear()} Rawijli</footer>
    </div>
  );
}
