"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function TasksError({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="font-display text-2xl">Tasks unavailable</h1>
      <p role="alert">The latest task status could not be loaded. Check the connection and retry.</p>
      <Button onClick={retry}>Try again</Button>
      <Link className="py-3 text-center underline" href="/team">Back to team</Link>
    </main>
  );
}
