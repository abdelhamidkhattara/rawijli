import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/server/auth/session";
import { ProShell } from "@/components/shell";

async function ProGate({ children }: { children: ReactNode }) {
  await connection();
  const actor = await getSessionActor();
  if (!actor) redirect("/login");
  if (actor.role !== "freelancer") redirect(actor.role === "owner" ? "/app" : "/admin");
  return <ProShell>{children}</ProShell>;
}

export default function ProLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-screen place-items-center bg-background">
          <p className="text-sm text-muted-foreground">Loading workspace.</p>
        </div>
      }
    >
      <ProGate>{children}</ProGate>
    </Suspense>
  );
}
