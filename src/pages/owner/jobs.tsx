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
import type { Skill } from "@/types";

export function JobsPage() {
  const { user } = useAuth();
  const db = useDb();
  const jobs = db.jobs.filter((j) => j.workspaceId === user!.workspaceId);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", budget: "1200" });

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-bold">Job briefs</h1>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={async () => {
              await marketplaceService.postJob({
                workspaceId: user!.workspaceId!,
                title: "Pause the leak — Meta buyer sprint",
                description: "AI brief: Brand Film is 0.30x ROAS. Need a buyer to pause it, rebuild prospecting, keep retargeting.",
                skills: ["media_buying"],
                budget: 2800,
                aiGenerated: true,
              });
              toast.success("AI wrote a brief from account weak spots");
            }}
          >
            Auto-write with AI
          </Button>
          <Button onClick={() => setOpen(true)}>New brief</Button>
        </div>
      </div>
      {jobs.map((j) => {
        const proposals = db.proposals.filter((p) => p.jobId === j.id);
        return (
          <Card key={j.id}>
            <CardHeader>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <CardTitle>{j.title}</CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">{j.description}</p>
                </div>
                <Badge>{j.status}</Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-2 text-sm">
                <span>Budget ${j.budget}</span>
                {j.aiGenerated && <Badge variant="accent">AI brief</Badge>}
              </div>
              {proposals.map((p) => {
                const fl = db.freelancers.find((f) => f.id === p.freelancerId);
                return (
                  <div key={p.id} className="rounded-lg border p-3 text-sm">
                    <p className="font-medium">
                      {fl?.name} · ${p.bid} · {p.days} days
                    </p>
                    <p className="text-muted-foreground">{p.cover}</p>
                    {j.status === "open" && (
                      <Button
                        className="mt-2"
                        size="sm"
                        onClick={() => marketplaceService.hire(j.id, p.freelancerId).then(() => toast.success("Hired + access granted"))}
                      >
                        Hire & grant access
                      </Button>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );
      })}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Post a brief</DialogTitle>
          <form
            className="mt-3 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              await marketplaceService.postJob({
                workspaceId: user!.workspaceId!,
                title: form.title,
                description: form.description,
                skills: ["media_buying"] as Skill[],
                budget: Number(form.budget),
                aiGenerated: false,
              });
              toast.success("Brief posted");
              setOpen(false);
            }}
          >
            <Label>Title</Label>
            <Input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <Label>Description</Label>
            <Textarea required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <Label>Budget</Label>
            <Input type="number" value={form.budget} onChange={(e) => setForm({ ...form, budget: e.target.value })} />
            <Button className="w-full">Publish</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
