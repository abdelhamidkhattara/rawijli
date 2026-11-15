import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/misc";
import { Badge } from "@/components/ui/badge";
import { accessService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import type { PermissionKey } from "@/types";

const labels: { key: PermissionKey; title: string; hint: string }[] = [
  { key: "view_analytics", title: "View analytics", hint: "See Meta + TikTok numbers inside Rawijli" },
  { key: "draft_campaigns", title: "Draft campaigns", hint: "Build ads that sit in your approval queue" },
  { key: "schedule_posts", title: "Schedule organic posts", hint: "Place items on the content calendar" },
  { key: "upload_creatives", title: "Upload creatives", hint: "Drop images and video into the studio" },
  { key: "adjust_budgets", title: "Adjust budgets", hint: "Still requires Approve & Publish" },
];

export function TeamPage() {
  const { user } = useAuth();
  const db = useDb();
  const grants = db.grants.filter((g) => g.workspaceId === user!.workspaceId);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-bold">Workspace access</h1>
        <p className="text-sm text-muted-foreground">One toggle. They work in Rawijli, not in Business Suite.</p>
      </div>
      {grants.length === 0 && <p className="text-sm text-muted-foreground">Hire someone first — then their switchboard appears here.</p>}
      {grants.map((g) => {
        const f = db.freelancers.find((x) => x.id === g.freelancerId);
        return (
          <Card key={g.id}>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle>{f?.name}</CardTitle>
                <p className="text-sm text-muted-foreground">{f?.headline}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant={g.accessEnabled ? "success" : "muted"}>{g.accessEnabled ? "Access on" : "Revoked"}</Badge>
                <Switch
                  checked={g.accessEnabled}
                  onCheckedChange={(v) => accessService.setAccess(g.id, v).then(() => toast(v ? "Access granted" : "Access revoked"))}
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {labels.map((l) => (
                <div key={l.key} className="flex items-center justify-between rounded-lg border px-3 py-2">
                  <div>
                    <p className="text-sm font-medium">{l.title}</p>
                    <p className="text-xs text-muted-foreground">{l.hint}</p>
                  </div>
                  <Switch
                    checked={g.permissions[l.key]}
                    disabled={!g.accessEnabled}
                    onCheckedChange={(v) => accessService.setPermission(g.id, l.key, v)}
                  />
                </div>
              ))}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
