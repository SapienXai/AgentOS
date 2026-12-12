"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function SimulatorError({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="font-display text-2xl">Routing test unavailable</h1>
      <p role="alert">The simulator could not load. Your routing settings are unchanged.</p>
      <Button onClick={retry}>Try again</Button>
      <Link className="py-3 text-center underline" href="/knowledge?section=channels">Back to channels</Link>
    </main>
  );
}
