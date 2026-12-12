export default function LoadingTasks() {
  return (
    <main className="mx-auto grid max-w-4xl gap-4 p-6 pt-20" role="status">
      <h1 className="workforce-heading font-semibold">Loading tasks…</h1>
      {[1, 2, 3].map(row => <div key={row} aria-hidden className="h-24 rounded-xl border bg-card motion-safe:animate-pulse" />)}
    </main>
  );
}
