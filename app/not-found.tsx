import Link from "next/link";

export const metadata = { title: "Page not found · AgentOS" };

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 text-foreground">
      <div className="rounded-[24px] border border-border bg-card px-8 py-10 text-center shadow-[0_24px_80px_rgba(0,0,0,0.35)] backdrop-blur-xl">
        <p className="text-[11px] uppercase tracking-[0.32em] text-muted-foreground">OpenClaw</p>
        <h1 className="mt-3 font-display text-3xl">Page not found</h1>
        <p className="mt-3 max-w-md text-sm leading-6 text-muted-foreground">
          The requested AgentOS route does not exist in this workspace.
        </p>
        <Link href="/" className="mt-4 inline-flex min-h-11 items-center font-medium text-primary underline">Return to Mission Control</Link>
      </div>
    </main>
  );
}
