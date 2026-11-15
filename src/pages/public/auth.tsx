import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { PublicHeader } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { homeFor, useAuth } from "@/state/auth";
import type { Role } from "@/types";

const demos = [
  { role: "Business owner", email: "owner@rawijli.com" },
  { role: "Freelancer", email: "freelancer@rawijli.com" },
  { role: "Admin", email: "admin@rawijli.com" },
];

export function LoginPage() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState("owner@rawijli.com");
  const [password, setPassword] = useState("password");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const u = await login(email, password);
      toast.success(`Welcome back, ${u.name.split(" ")[0]}`);
      nav(homeFor(u.role));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <div className="container grid max-w-4xl gap-8 py-16 md:grid-cols-[1.1fr_.9fr]">
        <div>
          <h1 className="font-display text-3xl font-bold">Sign in to Rawijli</h1>
          <p className="mt-2 text-muted-foreground">Seeded sandbox — every control is wired. Password is always `password`.</p>
          <div className="mt-6 space-y-2">
            {demos.map((d) => (
              <button
                key={d.email}
                className="flex w-full items-center justify-between rounded-xl border bg-card px-4 py-3 text-left text-sm hover:border-primary"
                onClick={() => setEmail(d.email)}
              >
                <span className="font-medium">{d.role}</span>
                <span className="text-muted-foreground">{d.email}</span>
              </button>
            ))}
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Welcome back</CardTitle>
            <CardDescription>Use a demo account or any registered email.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={submit}>
              <div className="space-y-2">
                <Label>Email</Label>
                <Input value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
              </div>
              <div className="space-y-2">
                <Label>Password</Label>
                <Input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required />
              </div>
              <Button className="w-full" disabled={busy}>
                {busy ? "Signing in…" : "Sign in"}
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                New here? <Link to="/register" className="text-primary">Create an account</Link>
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [role, setRole] = useState<Role>("owner");
  const [plan, setPlan] = useState<"starter" | "growth" | "scale">((params.get("plan") as "starter" | "growth" | "scale") || "starter");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "password", company: "" });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const u = await register({ ...form, role, plan: role === "owner" ? plan : undefined });
      toast.success(role === "freelancer" ? "Profile created — pending vetting" : "Workspace ready");
      nav(homeFor(u.role));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <div className="container max-w-lg py-16">
        <Card>
          <CardHeader>
            <CardTitle>Create your Rawijli account</CardTitle>
            <CardDescription>Pick a role. Freelancers land in vetting; owners get a workspace immediately.</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="space-y-4" onSubmit={submit}>
              <div className="grid grid-cols-2 gap-2">
                {(["owner", "freelancer"] as Role[]).map((r) => (
                  <button
                    type="button"
                    key={r}
                    onClick={() => setRole(r)}
                    className={`rounded-xl border px-3 py-3 text-sm font-medium ${role === r ? "border-primary bg-primary/5" : ""}`}
                  >
                    {r === "owner" ? "Business owner" : "Freelancer"}
                  </button>
                ))}
              </div>
              <div className="space-y-2">
                <Label>Full name</Label>
                <Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              {role === "owner" && (
                <div className="space-y-2">
                  <Label>Brand / company</Label>
                  <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
                </div>
              )}
              {role === "owner" && (
                <div className="space-y-2">
                  <Label>Plan</Label>
                  <div className="grid grid-cols-3 gap-2">
                    {(["starter", "growth", "scale"] as const).map((p) => (
                      <button
                        type="button"
                        key={p}
                        onClick={() => setPlan(p)}
                        className={`rounded-xl border px-3 py-2 text-sm font-medium capitalize ${plan === p ? "border-primary bg-primary/5" : ""}`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="space-y-2">
                <Label>Email</Label>
                <Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Password</Label>
                <Input type="password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </div>
              <Button className="w-full" disabled={busy}>
                {busy ? "Creating…" : "Create account"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
