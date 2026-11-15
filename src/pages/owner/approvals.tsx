import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { approvalService, deliverableService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";
import { when } from "@/lib/format";

export function ApprovalsPage() {
  const { user } = useAuth();
  const db = useDb();
  const rows = db.approvals.filter((a) => a.workspaceId === user!.workspaceId);
  const dels = db.deliverables.filter((d) => d.workspaceId === user!.workspaceId);

  return (
    <div className="space-y-6">
      <h1 className="font-display text-2xl font-bold">Approval queue</h1>
      {rows.map((a) => {
        const f = db.freelancers.find((x) => x.id === a.freelancerId);
        return (
          <Card key={a.id}>
            <CardHeader className="flex-row items-start justify-between">
              <div>
                <CardTitle>{a.title}</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">{a.summary}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  {f?.name} · {a.type.replace("_", " ")} · {when(a.createdAt)}
                </p>
              </div>
              <Badge variant={a.status === "pending" ? "warning" : a.status === "approved" ? "success" : "destructive"}>{a.status}</Badge>
            </CardHeader>
            {a.status === "pending" && (
              <CardContent className="flex gap-2">
                <Button
                  onClick={() => approvalService.decide(a.id, "approved").then(() => toast.success("Approved & published"))}
                >
                  Approve & Publish
                </Button>
                <Button variant="outline" onClick={() => approvalService.decide(a.id, "rejected").then(() => toast("Rejected"))}>
                  Reject
                </Button>
              </CardContent>
            )}
          </Card>
        );
      })}
      <h2 className="font-display text-xl font-semibold">Deliverables</h2>
      {dels.map((d) => (
        <Card key={d.id}>
          <CardHeader>
            <CardTitle>{d.title}</CardTitle>
            <p className="text-sm text-muted-foreground">{d.notes}</p>
          </CardHeader>
          {d.status === "submitted" && (
            <CardContent className="flex gap-2">
              <Button size="sm" onClick={() => deliverableService.review(d.id, "approved").then(() => toast.success("Accepted"))}>
                Accept
              </Button>
              <Button size="sm" variant="outline" onClick={() => deliverableService.review(d.id, "revision")}>
                Request revision
              </Button>
            </CardContent>
          )}
        </Card>
      ))}
    </div>
  );
}
