"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { PublicHeader } from "@/components/shell";
import { PublicFooter } from "@/components/brand";
import { AuthShell } from "@/components/auth-layout";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { homeFor, useAuth } from "@/state/auth";

export default function LoginPage() {
  const { login } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const u = await login(email, password);
      toast.success(`Welcome back, ${u.name.split(" ")[0]}`);
      router.push(homeFor(u.role));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <PublicHeader />
      <div className="flex flex-1 items-center">
        <div className="w-full">
          <AuthShell
            brandTitle="Sign in to Rawijli"
            brandBody="Your campaigns, AI copilot and vetted freelancers in one permission-safe workspace."
            formTitle="Welcome back"
            formDescription="Enter your registered email and password to continue."
            footerNote={
              <>
                New here?{" "}
                <Link href="/register" className="font-semibold text-primary-700 hover:underline">
                  Create an account
                </Link>
              </>
            }
          >
            <form className="space-y-4" onSubmit={submit}>
              <div className="space-y-2">
                <Label htmlFor="login-email">Email</Label>
                <Input
                  id="login-email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="login-password">Password</Label>
                <Input
                  id="login-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                />
              </div>
              <Button className="w-full" size="lg" disabled={busy}>
                {busy ? "Signing in..." : "Sign in"}
              </Button>
            </form>
          </AuthShell>
        </div>
      </div>
      <PublicFooter />
    </div>
  );
}
