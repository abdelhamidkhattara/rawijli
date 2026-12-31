"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Briefcase, UserRound } from "lucide-react";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { AuthShell } from "@/components/auth-layout";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { homeFor, useAuth } from "@/state/auth";
import { cn } from "@/lib/utils";

function RegisterForm() {
  const { register } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const requestedPlan = params.get("plan");
  const [role, setRole] = useState<"owner" | "freelancer">("owner");
  const [plan, setPlan] = useState<"starter" | "growth" | "scale">(
    requestedPlan === "growth" || requestedPlan === "scale" ? requestedPlan : "starter",
  );
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "", company: "" });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const u = await register({ ...form, role, plan: role === "owner" ? plan : undefined });
      toast.success(role === "freelancer" ? "Profile created - pending vetting" : "Workspace ready");
      router.push(homeFor(u.role));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      brandTitle="Build your growth team — without handing over the keys"
      brandBody="Freelancers join free and get vetted; owners get a workspace with granular permissions and an approval queue immediately."
      formTitle="Create your Rawijli account"
      formDescription="Pick a role. Freelancers land in vetting; owners get a workspace immediately."
      sideContent={
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl bg-white/[0.05] p-3.5 ring-1 ring-inset ring-white/10">
            <p className="font-display text-lg font-bold text-white">14 days</p>
            <p className="text-xs text-white/65">Trial on owner registration</p>
          </div>
          <div className="rounded-xl bg-white/[0.05] p-3.5 ring-1 ring-inset ring-white/10">
            <p className="font-display text-lg font-bold text-white">5 controls</p>
            <p className="text-xs text-white/65">Granular workspace permissions</p>
          </div>
        </div>
      }
      footerNote={
        <>
          Already have an account?{" "}
          <Link href="/login" className="font-semibold text-primary-700 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-2">
          <Label>Role</Label>
          <div className="grid grid-cols-2 gap-3">
            {(["owner", "freelancer"] as const).map((r) => {
              const Icon = r === "owner" ? Briefcase : UserRound;
              return (
                <button
                  type="button"
                  key={r}
                  aria-pressed={role === r}
                  onClick={() => setRole(r)}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-all",
                    role === r
                      ? "border-brand-orange bg-primary/10 text-foreground ring-2 ring-ring/15"
                      : "border-border bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                  )}
                >
                  <Icon className={cn("h-4 w-4", role === r && "text-primary-700")} />
                  {r === "owner" ? "Business owner" : "Freelancer"}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="register-name">Full name</Label>
            <Input id="register-name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" />
          </div>
          {role === "owner" ? (
            <div className="space-y-2">
              <Label htmlFor="register-company">Brand / company</Label>
              <Input id="register-company" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} autoComplete="organization" />
            </div>
          ) : null}
        </div>

        {role === "owner" && (
          <div className="space-y-2">
            <Label>Plan</Label>
            <div className="grid grid-cols-3 gap-2">
              {(["starter", "growth", "scale"] as const).map((p) => (
                <button
                  type="button"
                  key={p}
                  aria-pressed={plan === p}
                  onClick={() => setPlan(p)}
                  className={cn(
                    "rounded-xl border px-3 py-2.5 text-sm font-semibold capitalize transition-all",
                    plan === p
                      ? "border-brand-orange bg-primary/10 text-foreground ring-2 ring-ring/15"
                      : "border-border bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="register-email">Email</Label>
          <Input id="register-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="register-password">Password</Label>
          <Input
            id="register-password"
            type="password"
            required
            minLength={8}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            autoComplete="new-password"
          />
        </div>
        <Button className="w-full" size="lg" disabled={busy}>
          {busy ? "Creating..." : "Create account"}
        </Button>
      </form>
    </AuthShell>
  );
}

export default function RegisterPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <div className="flex flex-1 items-center">
        <Suspense fallback={<p className="w-full p-8 text-center text-sm text-muted-foreground">Loading...</p>}>
          <RegisterForm />
        </Suspense>
      </div>
      <PublicFooter />
    </div>
  );
}
