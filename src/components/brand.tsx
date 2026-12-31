import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Official Rawijli brand assets — byte-for-byte copies of the supplied SVG files.
 * Geometry, proportions and colors are never modified: rendered via <Image> with intrinsic width/height and object-contain.
 * On dark surfaces the horizontal lockup (whose wordmark is dark #12122b inside the official asset) is placed on a clean
 * white brand plate so contrast stays legible without altering the asset itself.
 */
const LOCKUP_SRC = "/brand/rawijli-logo.svg";
const MARK_SRC = "/brand/rawijli-mark.svg";

export function Logo({
  className,
  light = false,
  size = "md",
  markOnly = false,
}: {
  className?: string;
  light?: boolean;
  size?: "sm" | "md" | "lg";
  markOnly?: boolean;
}) {
  const markBox = size === "sm" ? "h-8 w-8" : size === "lg" ? "h-12 w-12" : "h-9 w-9";
  const lockupH = size === "sm" ? "h-8" : size === "lg" ? "h-12" : "h-10";

  if (markOnly) {
    return <LogoMark className={cn(markBox, className)} />;
  }

  if (light) {
    // Explicit dark background: white brand plate keeps official lockup colors crisp and unchanged.
    return (
      <span data-no-translate className={cn("inline-flex items-center rounded-xl bg-white px-2.5 py-1.5 shadow-xs ring-1 ring-black/5", className)}>
        <Image src={LOCKUP_SRC} width={600} height={180} alt="Rawijli — Marketing + AI" className={cn(lockupH, "w-auto object-contain")} priority />
      </span>
    );
  }

  return (
    <span data-no-translate className="inline-flex items-center">
      <Image
        src={LOCKUP_SRC}
        width={600}
        height={180}
        alt="Rawijli — Marketing + AI"
        className={cn(
          lockupH,
          "w-auto object-contain dark:rounded-lg dark:bg-white dark:px-2 dark:py-1 dark:h-9",
          className,
        )}
        priority
      />
    </span>
  );
}

export function LogoMark({ className }: { className?: string }) {
  return (
    <span data-no-translate className={cn("inline-flex shrink-0 items-center justify-center", className)}>
      <Image
        src={MARK_SRC}
        width={180}
        height={180}
        alt="Rawijli"
        className="h-full w-full object-contain"
        priority
      />
    </span>
  );
}

export function PublicFooter() {
  return (
    <footer className="bg-navy text-white">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-8 md:flex-row md:items-center">
          <div className="space-y-3">
            <Logo light size="md" />
            <p className="max-w-sm text-sm text-white/65">
              The AI marketing workspace and vetted freelance marketplace — built for permission-safe growth.
            </p>
          </div>
          <nav className="grid grid-cols-2 gap-x-12 gap-y-3 text-sm sm:grid-cols-4" aria-label="Footer">
            <Link href="/" className="text-white/75 transition-colors hover:text-white">Home</Link>
            <Link href="/freelancers" className="text-white/75 transition-colors hover:text-white">Freelancers</Link>
            <Link href="/pricing" className="text-white/75 transition-colors hover:text-white">Pricing</Link>
            <Link href="/login" className="text-white/75 transition-colors hover:text-white">Sign in</Link>
          </nav>
        </div>
        <div className="mt-10 flex flex-col justify-between gap-3 border-t border-white/10 pt-6 text-xs text-white/55 sm:flex-row sm:items-center">
          <p>© Rawijli — AI marketing workspace</p>
          <p className="text-white/45">Midnight Navy · Rawijli Orange · Built for clarity and control</p>
        </div>
      </div>
    </footer>
  );
}
