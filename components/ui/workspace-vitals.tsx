"use client";

import { useReportWebVitals } from "next/web-vitals";

// A local integration point only. Do not forward URLs, DOM targets, or session data.
const report: Parameters<typeof useReportWebVitals>[0] = ({ name, value, rating }) => {
  if (name !== "CLS" && name !== "LCP" && name !== "INP") return;
  window.dispatchEvent(new CustomEvent("agentos:web-vital", {
    detail: { name, value, rating, viewport: window.innerWidth < 1024 ? "compact" : "desktop" }
  }));
};

export function WorkspaceVitals() {
  useReportWebVitals(report);
  return null;
}
