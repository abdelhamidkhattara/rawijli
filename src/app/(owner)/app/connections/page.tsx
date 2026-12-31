"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { connectionService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";
import type { IntegrationStatus } from "@/shared/types/domain";

type ConnectionKind = "page" | "profile" | "ad_account" | "tiktok_account";

function ConnectionsContent() {
  const { user } = useAuth();
  const db = useDb();
  const router = useRouter();
  const ws = user?.workspaceId ?? "";
  const params = useSearchParams();
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toastedKey = useRef<string | null>(null);

  const rows = ws ? db.connections.filter((c) => c.workspaceId === ws) : [];
  const connected = params.get("connected");
  const error = params.get("error");

  useEffect(() => {
    let alive = true;
    connectionService
      .status()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!connected && !error) return;
    const key = `${connected ?? ""}|${error ?? ""}`;
    if (toastedKey.current === key) return;
    toastedKey.current = key;
    if (connected) toast.success(connected);
    if (error) toast.error(error);
    router.replace("/app/connections", { scroll: false });
  }, [connected, error, router]);

  if (!user || !ws) return null;

  function startOAuth(platform: "meta" | "tiktok", kind: ConnectionKind, rerequest = false) {
    window.location.href = connectionService.oauthUrl(platform, ws, kind, rerequest ? { rerequest: true } : undefined);
  }

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    try {
      toast.success(await fn());
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Account connections</h1>
        <p className="text-sm text-muted-foreground">Link once. Freelancers work through Rawijli — they never get your logins.</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => startOAuth("meta", "ad_account")}>Connect Meta ad account</Button>
        <Button variant="outline" onClick={() => startOAuth("meta", "page")}>
          Connect Facebook page
        </Button>
        <Button variant="outline" onClick={() => startOAuth("meta", "profile")}>
          Connect Instagram
        </Button>
        <Button variant="outline" onClick={() => startOAuth("tiktok", "tiktok_account")}>
          Connect TikTok
        </Button>
      </div>

      {status && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap gap-2">
            <Badge variant={status.meta ? "success" : "muted"}>Meta OAuth {status.meta ? "configured" : "not configured"}</Badge>
            <Badge variant={status.tiktok ? "success" : "muted"}>TikTok OAuth {status.tiktok ? "configured" : "not configured"}</Badge>
            <Badge variant={status.ai ? "success" : "muted"}>AI {status.ai ? "configured" : "sandbox"}</Badge>
          </div>
          <p>
            {`Active connector drivers: Meta ${status.metaDriver ?? (status.meta ? "live" : "sandbox")} · TikTok ${status.tiktokDriver ?? (status.tiktok ? "live" : "sandbox")}. Successful login only enables permissions you approve.`}
          </p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {rows.map((c) => {
          const scopes = c.scopes ?? [];
          const missing = c.missingScopes ?? [];
          const caps = c.capabilities ?? {};
          return (
            <Card key={c.id}>
              <CardHeader className="flex-row items-start justify-between">
                <div>
                  <CardTitle>{c.name}</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    {c.kind.replace("_", " ")} · {c.externalId}
                  </p>
                </div>
                <Badge variant={c.status === "connected" ? "success" : c.status === "needs_reauth" ? "warning" : "muted"}>
                  {c.status.replace("_", " ")}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  {`Synced ${when(c.lastSyncAt)} · ${c.driver === "live" ? "live" : "sandbox"}${c.driver === "live" && c.tokenExpiresAt ? ` · token expires ${when(c.tokenExpiresAt)}` : ""}`}
                </p>
                {c.lastError && <p className="text-xs text-destructive">{c.lastError}</p>}

                {(scopes.length > 0 || missing.length > 0) && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap gap-1">
                      {scopes.slice(0, 8).map((s) => (
                        <Badge key={`granted-${s}`} variant="muted" className="normal-case tracking-normal">
                          {s}
                        </Badge>
                      ))}
                      {missing.map((s) => (
                        <Badge key={`missing-${s}`} variant="warning" className="normal-case tracking-normal">
                          {`missing: ${s}`}
                        </Badge>
                      ))}
                    </div>
                    {missing.length > 0 && (
                      <p className="text-xs text-amber-800">
                        {`Partial authorization: ${missing.join(", ")} ${missing.length === 1 ? "was" : "were"} not approved. Related features stay disabled until reconnected with those permissions.`}
                      </p>
                    )}
                  </div>
                )}

                {c.platform === "tiktok" && c.driver === "live" && caps.publishVideo === false && (
                  <p className="text-xs text-amber-800">{"TikTok video publishing is not authorized on this connection (video.publish not granted)."}</p>
                )}
                {c.platform === "meta" && c.kind === "ad_account" && c.driver === "live" && caps.adsManage === false && (
                  <p className="text-xs text-muted-foreground">{"Ad account access is read-only (ads_management not granted)."}</p>
                )}

                <div className="flex flex-wrap gap-2">
                  {c.status === "connected" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === `sync-${c.id}`}
                      onClick={() =>
                        run(`sync-${c.id}`, async () => {
                          await connectionService.sync(c.id);
                          return "Synced";
                        })
                      }
                    >
                      <RefreshCw className="mr-1 h-3.5 w-3.5" /> Sync
                    </Button>
                  )}
                  {c.status !== "connected" && (
                    <Button
                      size="sm"
                      disabled={busy === `reconnect-${c.id}`}
                      onClick={() => {
                        if (c.driver === "live") startOAuth(c.platform, c.kind, true);
                        else
                          run(`reconnect-${c.id}`, async () => {
                            await connectionService.reconnect(c.id);
                            return "Reconnected";
                          });
                      }}
                    >
                      Reconnect
                    </Button>
                  )}
                  {c.status !== "disconnected" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy === `disconnect-${c.id}`}
                      onClick={() =>
                        run(`disconnect-${c.id}`, async () => {
                          await connectionService.disconnect(c.id);
                          return "Disconnected";
                        })
                      }
                    >
                      Disconnect
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
        {rows.length === 0 && (
          <Card className="md:col-span-2">
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No accounts connected yet. Use the buttons above to connect Meta or TikTok, or keep working with sandbox accounts.
            </CardContent>
          </Card>
        )}
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-4">
        <span className="self-center text-xs text-muted-foreground">Sandbox demo:</span>
        <Button
          variant="outline"
          size="sm"
          disabled={busy === "sandbox-meta"}
          onClick={() =>
            run("sandbox-meta", async () => {
              await connectionService.connect(ws, "ad_account", "Sandbox Meta ad account");
              return "Meta ad account linked (sandbox)";
            })
          }
        >
          Link sandbox Meta ad account
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy === "sandbox-tiktok"}
          onClick={() =>
            run("sandbox-tiktok", async () => {
              await connectionService.connect(ws, "tiktok_account", "Sandbox TikTok account");
              return "TikTok linked (sandbox)";
            })
          }
        >
          Link sandbox TikTok
        </Button>
      </div>
    </div>
  );
}

export default function ConnectionsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading connections…</p>}>
      <ConnectionsContent />
    </Suspense>
  );
}
