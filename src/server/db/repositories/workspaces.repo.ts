import "server-only";

import { eq } from "drizzle-orm";
import type { Db } from "../drizzle";
import { workspaces } from "../schema";

export async function findWorkspaceById(db: Db, id: string) {
  const rows = await db.select().from(workspaces).where(eq(workspaces.id, id)).limit(1);
  return rows[0] ?? null;
}
