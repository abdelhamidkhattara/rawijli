import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">The requested resource could not be found.</p>
      <Link href="/" className="text-sm font-medium text-primary underline underline-offset-4">
        Return to Rawijli
      </Link>
    </main>
  );
}
