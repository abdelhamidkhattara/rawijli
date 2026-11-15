import { cn } from "@/lib/utils";

export function Logo({ className, light = false }: { className?: string; light?: boolean }) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-primary to-accent text-white shadow-sm">
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
          <path d="M12 3.2l1.7 4.5 4.8.8-3.7 3.2.9 4.7L12 14.2 8.3 16.4l.9-4.7-3.7-3.2 4.8-.8L12 3.2z" />
        </svg>
      </span>
      <span className={cn("font-display text-lg font-bold tracking-tight", light ? "text-white" : "text-foreground")}>
        Rawijli
      </span>
    </div>
  );
}
