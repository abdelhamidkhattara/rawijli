import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/misc";
import { Input, Label, Textarea } from "@/components/ui/input";
import { marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";

export function FreelancerJobs() {
  const { user } = useAuth();
  const db = useDb();
  const open = db.jobs.filter((j) => j.status === "open");
  const [jobId, setJobId] = useState<string | null>(null);
  const [cover, setCover] = useState("I can start this week and work entirely inside your Rawijli workspace.");
  const [bid, setBid] = useState("1200");

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-bold">Open briefs</h1>
      {open.map((j) => {
        const ws = db.workspaces.find((w) => w.id === j.workspaceId);
        const mine = db.proposals.find((p) => p.jobId === j.id && p.freelancerId === user!.freelancerId);
        return (
          <Card key={j.id}>
            <CardHeader>
              <CardTitle>{j.title}</CardTitle>
              <p className="text-sm text-muted-foreground">
                {ws?.name} · ${j.budget}
              </p>
            </CardHeader>
            <CardContent>
              <p className="text-sm">{j.description}</p>
              <div className="mt-2 flex gap-1">
                {j.skills.map((s) => (
                  <Badge key={s} variant="muted">
                    {s.replace("_", " ")}
                  </Badge>
                ))}
              </div>
              {mine ? (
                <p className="mt-3 text-sm text-success">Proposal sent (${mine.bid})</p>
              ) : (
                <Button className="mt-3" size="sm" onClick={() => setJobId(j.id)}>
                  Send proposal
                </Button>
              )}
            </CardContent>
          </Card>
        );
      })}
      <Dialog open={!!jobId} onOpenChange={() => setJobId(null)}>
        <DialogContent>
          <DialogTitle>Proposal</DialogTitle>
          <form
            className="mt-3 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              await marketplaceService.propose(jobId!, cover, Number(bid), 7);
              toast.success("Proposal sent");
              setJobId(null);
            }}
          >
            <Label>Cover</Label>
            <Textarea value={cover} onChange={(e) => setCover(e.target.value)} />
            <Label>Bid</Label>
            <Input value={bid} onChange={(e) => setBid(e.target.value)} />
            <Button className="w-full">Submit</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
