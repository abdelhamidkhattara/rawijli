import { Link } from "react-router-dom";
import { PublicHeader } from "@/components/shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const tiers = [
  { name: "Starter", price: "$49", plan: "starter", points: ["1 workspace", "200 AI credits / mo", "1 freelancer seat", "Meta + TikTok connections"] },
  { name: "Growth", price: "$149", plan: "growth", points: ["Unlimited campaigns", "600 AI credits", "5 freelancer seats", "Approval queue + reports"], featured: true },
  { name: "Scale", price: "$399", plan: "scale", points: ["2,000 AI credits", "Unlimited seats", "Priority vetting", "White-glove onboarding"] },
];

export function PricingPage() {
  return (
    <div className="min-h-screen bg-background">
      <PublicHeader />
      <div className="container py-16">
        <h1 className="font-display text-4xl font-bold">Pricing for operators, not agencies</h1>
        <p className="mt-3 max-w-xl text-muted-foreground">
          Freelancers join free (we take a marketplace cut on contracts). Owners pay for the copilot, connections, and
          workspace seats.
        </p>
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {tiers.map((t) => (
            <Card key={t.name} className={t.featured ? "border-primary shadow-pop" : ""}>
              <CardHeader>
                <CardTitle>{t.name}</CardTitle>
                <p className="font-display text-3xl font-bold">
                  {t.price}
                  <span className="text-sm font-medium text-muted-foreground"> / mo</span>
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <ul className="space-y-2 text-sm text-muted-foreground">
                  {t.points.map((p) => (
                    <li key={p}>· {p}</li>
                  ))}
                </ul>
                <Button className="w-full" variant={t.featured ? "default" : "outline"} asChild>
                  <Link to={`/register?plan=${t.plan}`}>Start as owner</Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
