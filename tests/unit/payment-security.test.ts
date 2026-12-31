import { describe, it, expect, afterEach } from "vitest";
import { getAppEnvironment, isSandboxPaymentAllowed } from "@/server/payments/environment";
import { getPaymentProvider, getPaymentProviderStatus } from "@/server/payments/registry";
import { SandboxPaymentProvider } from "@/server/payments/sandbox-payment-provider";

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ["APP_ENV", "APP_ENVIRONMENT", "NODE_ENV", "PAYMENT_PROVIDER"]) {
    if (k === "NODE_ENV") { if (savedEnv.NODE_ENV !== undefined) Reflect.set(process.env, "NODE_ENV", savedEnv.NODE_ENV); continue; }
    if (k in savedEnv) process.env[k] = savedEnv[k] as string;
    else delete process.env[k];
  }
});

describe("SandboxPaymentProvider development-only enforcement", () => {
  it("blocks sandbox in APP_ENV=production even when PAYMENT_PROVIDER=sandbox is explicitly set", () => {
    process.env.APP_ENV = "production";
    process.env.PAYMENT_PROVIDER = "sandbox";
    expect(() => getPaymentProvider()).toThrowError(expect.objectContaining({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" }));
  });

  it("blocks direct new SandboxPaymentProvider() instantiation in production (defense in depth on all 4 methods)", () => {
    process.env.APP_ENV = "production";
    const sp = new SandboxPaymentProvider();
    expect(() => sp.hold(100, "x")).toThrowError(expect.objectContaining({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" }));
    expect(() => sp.release("x", 50)).toThrowError(expect.objectContaining({ status: 503 }));
    expect(() => sp.refund("x", 50)).toThrowError(expect.objectContaining({ status: 503 }));
    expect(() => sp.subscribe("scale", "x")).toThrowError(expect.objectContaining({ status: 503 }));
  });

  it("fails closed to production sandbox-blocked when APP_ENV is unset and NODE_ENV=production", () => {
    delete process.env.APP_ENV;
    delete process.env.APP_ENVIRONMENT;
    Reflect.set(process.env, "NODE_ENV", "production");
    process.env.PAYMENT_PROVIDER = "sandbox";
    expect(getAppEnvironment()).toBe("production");
    expect(isSandboxPaymentAllowed()).toBe(false);
    expect(() => getPaymentProvider()).toThrowError(expect.objectContaining({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" }));
  });

  it("blocks sandbox in staging (development-only scope)", () => {
    process.env.APP_ENV = "staging";
    process.env.PAYMENT_PROVIDER = "sandbox";
    expect(isSandboxPaymentAllowed()).toBe(false);
    expect(() => getPaymentProvider()).toThrowError(expect.objectContaining({ status: 503 }));
  });

  it("allows sandbox in local/development/testing/test and preserves exact legacy return shapes", () => {
    for (const appEnv of ["local", "development", "testing", "test"]) {
      process.env.APP_ENV = appEnv;
      process.env.PAYMENT_PROVIDER = "sandbox";
      const p = getPaymentProvider();
      expect(p.driver).toBe("sandbox");
      expect(p.hold(250, "ref-1")).toEqual({ reference: "sandbox_hold_ref-1", status: "held", amount: 250 });
      expect(p.release("h1", 75)).toEqual({ reference: "h1", status: "released", amount: 75 });
      expect(p.release("h1")).toEqual({ reference: "h1", status: "released", amount: null });
      expect(p.refund("h1", 25)).toEqual({ reference: "h1", status: "refunded", amount: 25 });
      expect(p.subscribe("scale", "ws1")).toEqual({ reference: "sandbox_subscription_ws1", status: "active", plan: "scale" });
    }
  });

  it("never integrates or simulates live providers (non-sandbox values throw 503 'not integrated')", () => {
    process.env.APP_ENV = "production";
    for (const prov of ["stripe", "paymob", "paypal"]) {
      process.env.PAYMENT_PROVIDER = prov;
      try {
        getPaymentProvider();
        throw new Error("Expected getPaymentProvider to throw");
      } catch (e) {
        expect(e).toMatchObject({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" });
        expect((e as Error).message).toContain("not integrated");
      }
      const st = getPaymentProviderStatus();
      expect(st.livePaymentsActive).toBe(false);
      expect(st.realEscrowActive).toBe(false);
      expect(st.isSandbox).toBe(false);
    }
  });

  it("getPaymentProviderStatus reports truthful non-sandbox status when sandbox is disabled in production", () => {
    process.env.APP_ENV = "production";
    process.env.PAYMENT_PROVIDER = "sandbox";
    const st = getPaymentProviderStatus();
    expect(st.isSandbox).toBe(false);
    expect(st.sandboxAllowed).toBe(false);
    expect(st.livePaymentsActive).toBe(false);
    expect(st.realEscrowActive).toBe(false);
    expect(st.liveProviderIntegrated).toBe(false);
    expect(st.label).toContain("disabled");
  });
});
