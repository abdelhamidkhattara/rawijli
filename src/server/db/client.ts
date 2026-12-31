import "server-only";

import { getServerEnv } from "@/env";

export function getDatabaseUrl(): string {
  const env = getServerEnv();
  if (!env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured. Set it before using database-backed modules.");
  }
  return env.DATABASE_URL;
}
