import "server-only";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { getDatabaseUrl } from "./client";

declare global {
  var __rawijliPgClient: ReturnType<typeof postgres> | undefined;
}

function getClient() {
  if (!globalThis.__rawijliPgClient) {
    globalThis.__rawijliPgClient = postgres(getDatabaseUrl(), {
      max: 10,
      prepare: false,
    });
  }
  return globalThis.__rawijliPgClient;
}

export function getDb() {
  return drizzle(getClient(), { schema });
}

export type Db = ReturnType<typeof getDb>;
