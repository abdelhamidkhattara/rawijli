import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Card } from "./card";

/**
 * Reusable brand page header for Owner / Freelancer / Admin modules.
 */
export function PageHeader({
  title,
  subtitle,
  eyebrow,
  actions,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  eyebrow?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="min-w-0 space-y-1.5">
        {eyebrow ? <p className="text-xs font-semibold text-primary-700">{eyebrow}</p> : null}
        {title ? <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-[28px]">{title}</h1> : null}
        {subtitle ? <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2.5">{actions}</div> : null}
    </div>
  );
}

/**
 * Reusable KPI card with icon chip and subtle brand accent bar (never overuses orange).
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  hint,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn("relative overflow-hidden p-5", className)}>
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-primary/70 via-primary/20 to-transparent" />
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold text-muted-foreground">{label}</p>
        {Icon ? (
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground ring-1 ring-border/60">
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
      </div>
      <p className="mt-2.5 font-display text-2xl font-extrabold tracking-tight text-foreground sm:text-[28px]">{value}</p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}
