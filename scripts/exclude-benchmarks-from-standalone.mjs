import { rmSync } from "node:fs";

// Next.js copies instrumentation and middleware traces independently of the
// route exclusions. Keep the offline benchmark out of the standalone bundle.
const benchmarkDirectory = new URL(
  "../.next/standalone/docs/native-runtime-alignment/performance/",
  import.meta.url
);
rmSync(benchmarkDirectory, { recursive: true, force: true });
