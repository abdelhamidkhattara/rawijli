import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/server/auth/session";
import { OwnerShell } from "@/components/shell";

async function OwnerGate({ children }: { children: ReactNode }) {
  await connection();
  const actor = await getSessionActor();
  if (!actor) redirect("/login");
  if (actor.role !== "owner") redirect(actor.role === "admin" ? "/admin" : "/pro");
  return <OwnerShell>{children}</OwnerShell>;
}

export default function OwnerLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="grid min-h-screen place-items-center bg-background">
          <p className="text-sm text-muted-foreground">Loading workspace.</p>
        </div>
      }
    >
      <OwnerGate>{children}</OwnerGate>
    </Suspense>
  );
}
