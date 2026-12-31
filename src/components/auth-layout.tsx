import Link from "next/link";
import { CheckCircle2, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { Logo } from "./brand";

/**
 * Shared split brand layout for authentication pages (Login & Registration).
 * Dark Midnight Navy brand panel on desktop, compact brand strip on mobile; form on the right.
 */
export function AuthShell({
  brandTitle,
  brandBody,
  formTitle,
  formDescription,
  children,
  sideContent,
  footerNote,
}: {
  brandTitle: string;
  brandBody: string;
  formTitle: string;
  formDescription: string;
  children: React.ReactNode;
  sideContent?: React.ReactNode;
  footerNote?: React.ReactNode;
}) {
  const benefits = [
    { icon: Sparkles, text: "AI copilot that reads your Meta and TikTok numbers" },
    { icon: Lock, text: "Granular permissions — never share Facebook credentials" },
    { icon: ShieldCheck, text: "Approval queue before anything publishes or spends" },
  ];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8 lg:py-14">
      <div className="grid items-stretch gap-6 lg:grid-cols-[1fr_1.05fr] lg:gap-8">
        {/* Brand story panel */}
        <div className="navy-hero relative overflow-hidden rounded-3xl border border-navy/10 p-6 text-white shadow-pop sm:p-8 lg:p-10">
          <div className="relative z-10 flex h-full flex-col justify-between gap-8">
            <div>
              <Logo light size="md" />
              <h2 className="mt-8 font-display text-2xl font-extrabold leading-tight tracking-[-0.03em] text-white sm:text-3xl lg:text-[34px]">
                {brandTitle}
              </h2>
              <p className="mt-3 max-w-md text-sm leading-relaxed text-white/75 sm:text-base">{brandBody}</p>

              <ul className="mt-8 space-y-4">
                {benefits.map((b) => (
                  <li key={b.text} className="flex items-start gap-3 text-sm text-white/90">
                    <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-brand-orange/15 text-brand-orange ring-1 ring-inset ring-brand-orange/25">
                      <b.icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="leading-relaxed">{b.text}</span>
                  </li>
                ))}
              </ul>
            </div>

            {sideContent ? <div className="space-y-3">{sideContent}</div> : (
              <div className="flex items-center gap-2 text-xs text-white/60">
                <CheckCircle2 className="h-4 w-4 text-brand-orange" />
                <span>Permission-safe collaboration by design</span>
              </div>
            )}
          </div>
        </div>

        {/* Form card */}
        <div className="flex flex-col justify-center rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8 lg:p-10">
          <div className="mb-6">
            <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em] text-foreground sm:text-3xl">{formTitle}</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{formDescription}</p>
          </div>
          {children}
          {footerNote ? <div className="mt-6 border-t border-border pt-5 text-center text-sm text-muted-foreground">{footerNote}</div> : null}
        </div>
      </div>

      {/* Hidden link kept for screen readers / keyboard convenience on auth pages */}
      <p className="sr-only"><Link href="/">Back to Rawijli home</Link></p>
    </div>
  );
}
