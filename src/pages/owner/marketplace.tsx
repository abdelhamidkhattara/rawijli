import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Avatar } from "@/components/ui/misc";
import { CreativeArt } from "@/components/creative-art";
import { marketplaceService } from "@/services";
import { useAuth } from "@/state/auth";
import { useDb } from "@/hooks/use-db";

export function MarketplacePage() {
  const db = useDb();
  const list = db.freelancers.filter((f) => f.vetting === "approved");
  return (
    <div className="space-y-5">
      <h1 className="font-display text-2xl font-bold">Hire into this workspace</h1>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((f) => (
          <Card key={f.id}>
            <CardContent className="pt-5">
              <div className="flex gap-3">
                <Avatar src={db.users.find((u) => u.id === f.userId)?.avatar ?? ""} alt={f.name} />
                <div>
                  <p className="font-semibold">{f.name}</p>
                  <p className="text-sm text-muted-foreground">{f.headline}</p>
                </div>
              </div>
              <div className="mt-3 flex gap-1">
                {f.skills.map((s) => (
                  <Badge key={s} variant="muted">
                    {s.replace("_", " ")}
                  </Badge>
                ))}
              </div>
              <div className="mt-4 flex items-center justify-between">
                <span className="text-sm">{f.rating.toFixed(1)} ★ · ${f.hourlyRate}/hr</span>
                <Button size="sm" asChild>
                  <Link to={`/app/marketplace/${f.id}`}>Profile</Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function HireProfilePage() {
  const { id } = useParams();
  const { user } = useAuth();
  const db = useDb();
  const f = db.freelancers.find((x) => x.id === id);
  const job = db.jobs.find((j) => j.workspaceId === user!.workspaceId && j.status === "open");
  if (!f) return null;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <h1 className="font-display text-3xl font-bold">{f.name}</h1>
      <p className="text-muted-foreground">{f.headline}</p>
      <p className="text-sm leading-relaxed">{f.bio}</p>
      <div className="flex flex-wrap gap-2">
        {f.badges.map((b) => (
          <Badge key={b}>{b}</Badge>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {f.portfolio.map((p) => (
          <CreativeArt key={p.id} hue={p.hue} title={p.title} className="h-36" />
        ))}
      </div>
      {job ? (
        <Button
          onClick={async () => {
            await marketplaceService.hire(job.id, f.id);
            toast.success(`Hired ${f.name}. Access granted — toggle permissions anytime.`);
          }}
        >
          Hire onto open brief “{job.title}”
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Post an open brief first, then hire. Or enable access from the Access page after a contract exists.
        </p>
      )}
    </div>
  );
}
