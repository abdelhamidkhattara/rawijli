"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { authService } from "@/services";
import type { Role, User } from "@/shared/types/domain";

interface AuthCtx {
  user: User | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (input: { name: string; email: string; password: string; role: "owner" | "freelancer"; company?: string; plan?: string; headline?: string }) => Promise<User>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    authService.restore().then((restored) => {
      if (cancelled) return;
      setUser(restored);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<AuthCtx>(
    () => ({
      user,
      ready,
      login: async (e, p) => {
        const u = await authService.login(e, p);
        setUser(u);
        return u;
      },
      register: async (input) => {
        const u = await authService.register(input);
        setUser(u);
        return u;
      },
      logout: async () => {
        await authService.logout();
        setUser(null);
      },
      refresh: async () => {
        const restored = await authService.restore();
        setUser(restored);
      },
    }),
    [user, ready],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

export function homeFor(role: Role) {
  if (role === "owner") return "/app";
  if (role === "freelancer") return "/pro";
  return "/admin";
}
