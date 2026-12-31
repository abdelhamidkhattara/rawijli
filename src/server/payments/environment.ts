/**
 * Application deployment environment resolution (Laravel APP_ENV convention).
 *
 * Sandbox payments are DEVELOPMENT-ONLY:
 * - Explicit APP_ENV values 'local', 'development', 'testing', 'test' allow sandbox providers.
 * - 'production' (and 'staging' or any unrecognized deployment value) NEVER allows sandbox payments.
 * - If APP_ENV / APP_ENVIRONMENT is unset, bare `next start` (NODE_ENV=production) fails closed to 'production'
 *   so a misconfigured production deployment never silently runs simulated payments.
 */

export type EnvMap = Record<string, string | undefined>;

export function getAppEnvironment(env: EnvMap = process.env): string {
  const explicit = (env.APP_ENV || env.APP_ENVIRONMENT || "").trim().toLowerCase();
  if (explicit) return explicit;
  if (env.NODE_ENV === "production") return "production";
  if (env.NODE_ENV === "test") return "testing";
  return "development";
}

export function isSandboxPaymentAllowed(env: EnvMap = process.env): boolean {
  const appEnv = getAppEnvironment(env);
  return appEnv === "local" || appEnv === "development" || appEnv === "testing" || appEnv === "test";
}
