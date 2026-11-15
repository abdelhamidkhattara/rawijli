import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { connectionService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";
import type { IntegrationStatus } from "@/types";

export function ConnectionsPage() {
  const { user } = useAuth();
  const db = useDb();
  const [params] = useSearchParams();
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const rows = db.connections.filter((c) => c.workspaceId === user!.workspaceId);

  useEffect(() => {
    connectionService.status().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    const connected = params.get("connected");
    const error = params.get("error");
    if (connected) toast.success(connected);
    if (error) toast.error(error);
  }, [params]);

  function startOAuth(platform: "meta" | "tiktok", kind: "page" | "profile" | "ad_account" | "tiktok_account") {
    window.location.href = connectionService.oauthUrl(platform, user!.workspaceId!, kind);
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Account connections</h1>
        <p className="text-sm text-muted-foreground">Link once. Freelancers work through Rawijli — they never get your logins.</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => startOAuth("meta", "ad_account")}>Connect Meta ad account</Button>
        <Button variant="outline" onClick={() => startOAuth("meta", "page")}>Connect Facebook page</Button>
        <Button variant="outline" onClick={() => startOAuth("meta", "profile")}>Connect Instagram</Button>
        <Button variant="outline" onClick={() => startOAuth("tiktok", "tiktok_account")}>Connect TikTok</Button>
      </div>

      {status && (
        <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          <Badge variant={status.meta ? "success" : "muted"}>Meta OAuth {status.meta ? "configured" : "not configured"}</Badge>
          <Badge variant={status.tiktok ? "success" : "muted"}>TikTok OAuth {status.tiktok ? "configured" : "not configured"}</Badge>
          <Badge variant={status.ai ? "success" : "muted"}>AI {status.ai ? "configured" : "sandbox"}</Badge>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {rows.map((c) => (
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
                Synced {when(c.lastSyncAt)} · {c.driver === "live" ? "live" : "sandbox"}
              </p>
              {c.lastError && <p className="text-xs text-destructive">{c.lastError}</p>}
              <div className="flex gap-2">
                {c.status === "connected" && (
                  <Button size="sm" variant="outline" onClick={() => connectionService.sync(c.id).then(() => toast.success("Synced")).catch(() => toast.error("Sync failed"))}>
                    <RefreshCw className="mr-1 h-3.5 w-3.5" /> Sync
                  </Button>
                )}
                {c.status !== "connected" && (
                  <Button size="sm" onClick={() => (c.driver === "live" ? startOAuth(c.platform, c.kind) : connectionService.reconnect(c.id).then(() => toast.success("Reconnected")))}>
                    Reconnect
                  </Button>
                )}
                {c.status === "connected" && (
                  <Button size="sm" variant="outline" onClick={() => connectionService.disconnect(c.id).then(() => toast("Disconnected"))}>
                    Disconnect
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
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
          onClick={() => connectionService.connect(user!.workspaceId!, "ad_account", "Sandbox Meta ad account").then(() => toast.success("Meta ad account linked (sandbox)"))}
        >
          Link sandbox Meta ad account
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => connectionService.connect(user!.workspaceId!, "tiktok_account", "Sandbox TikTok account").then(() => toast.success("TikTok linked (sandbox)"))}
        >
          Link sandbox TikTok
        </Button>
      </div>
    </div>
  );
}
