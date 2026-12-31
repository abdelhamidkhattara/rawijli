import "server-only";

export interface AiConfig {
  /** Raw AI_PROVIDER value (legacy config('services.ai.driver'), default 'auto'). */
  driver: string;
  apiKey: string | null;
  baseUrl: string;
  model: string;
  timeoutSeconds: number;
  timeoutMs: number;
  /** Explicit opt-in to legacy sandbox fallback on live failures (default false — never silently fake live responses). */
  allowSandboxFallback: boolean;
}

export function getAiConfig(): AiConfig {
  const driver = (process.env.AI_PROVIDER ?? "auto").trim() || "auto";
  const apiKey = (process.env.DEEPSEEK_API_KEY ?? "").trim() || null;
  const baseUrl = (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").trim().replace(/\/+$/, "") || "https://api.deepseek.com";
  const model = (process.env.DEEPSEEK_MODEL ?? "deepseek-chat").trim() || "deepseek-chat";
  const rawTimeout = Number.parseInt(process.env.DEEPSEEK_TIMEOUT ?? "45", 10);
  const timeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 45;
  const allowSandboxFallback = ["1", "true", "yes"].includes((process.env.AI_FALLBACK_TO_SANDBOX ?? "").trim().toLowerCase());

  return {
    driver,
    apiKey,
    baseUrl,
    model,
    timeoutSeconds,
    timeoutMs: timeoutSeconds * 1000,
    allowSandboxFallback,
  };
}
