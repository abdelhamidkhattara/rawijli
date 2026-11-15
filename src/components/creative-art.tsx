import { cn } from "@/lib/utils";

export function CreativeArt({ hue, title, className }: { hue: number; title: string; className?: string }) {
  return (
    <div
      className={cn("relative overflow-hidden rounded-lg", className)}
      style={{
        background: `linear-gradient(145deg, hsl(${hue} 70% 42%), hsl(${(hue + 40) % 360} 80% 58%), hsl(${(hue + 80) % 360} 60% 28%))`,
      }}
    >
      <div className="absolute inset-0 opacity-40" style={{ backgroundImage: "radial-gradient(circle at 30% 20%, white, transparent 40%)" }} />
      <div className="absolute bottom-3 left-3 right-3 text-white">
        <p className="font-display text-sm font-semibold leading-tight drop-shadow">{title}</p>
      </div>
    </div>
  );
}
