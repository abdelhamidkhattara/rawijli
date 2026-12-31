import { z } from "zod";

const serverSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().optional(),
  DATABASE_URL: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32).optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  REDIS_URL: z.string().optional(),
  REDIS_KEY_PREFIX: z.string().optional(),
  REDIS_JOBS_WORKER: z.enum(["true", "false"]).optional(),
  PUBLIC_CACHE_TTL_SECONDS: z.string().optional(),
  API_RATE_LIMIT_PER_MIN: z.string().optional(),
  API_IP_RATE_LIMIT_PER_MIN: z.string().optional(),
  TRUSTED_PROXIES: z.string().optional(),
  MAX_JSON_BODY_BYTES: z.string().optional(),
  MAIL_MAILER: z.string().optional(),
  MAIL_HOST: z.string().optional(),
  MAIL_PORT: z.string().optional(),
  MAIL_USERNAME: z.string().optional(),
  MAIL_PASSWORD: z.string().optional(),
  MAIL_ENCRYPTION: z.string().optional(),
  MAIL_SCHEME: z.string().optional(),
  MAIL_FROM_ADDRESS: z.string().optional(),
  MAIL_FROM_NAME: z.string().optional(),
  MAIL_TIMEOUT_MS: z.string().optional(),
  FILESYSTEM_DISK: z.string().optional(),
  STORAGE_DRIVER: z.string().optional(),
  UPLOAD_LOCAL_ROOT: z.string().optional(),
  AWS_BUCKET: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  AWS_DEFAULT_REGION: z.string().optional(),
  AWS_ENDPOINT: z.string().optional(),
  AWS_USE_PATH_STYLE_ENDPOINT: z.string().optional(),
  S3_KEY_PREFIX: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  CRON_TIMEZONE: z.string().optional(),
  CRON_BASE_URL: z.string().optional(),
  CRON_HTTP_TIMEOUT_MS: z.string().optional(),
});

const clientSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().min(1).default("Rawijli"),
  NEXT_PUBLIC_DEFAULT_LOCALE: z.enum(["en", "ar"]).default("en"),
});

export type ServerEnv = z.infer<typeof serverSchema>;
export type ClientEnv = z.infer<typeof clientSchema>;

function formatIssues(issues: z.ZodIssue[]) {
  return issues.map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`).join("; ");
}

export function getServerEnv(): ServerEnv {
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid server environment: ${formatIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}

export function getClientEnv(): ClientEnv {
  const parsed = clientSchema.safeParse({
    NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
    NEXT_PUBLIC_DEFAULT_LOCALE: process.env.NEXT_PUBLIC_DEFAULT_LOCALE,
  });
  if (!parsed.success) {
    throw new Error(`Invalid client environment: ${formatIssues(parsed.error.issues)}`);
  }
  return parsed.data;
}
