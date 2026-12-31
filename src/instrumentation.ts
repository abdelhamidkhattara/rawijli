export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Dynamic import is guarded at runtime and excluded from Edge bundles via next.config.ts IgnorePlugin.
  const { registerNodeInstrumentation } = await import("./instrumentation-node");
  registerNodeInstrumentation();
}
