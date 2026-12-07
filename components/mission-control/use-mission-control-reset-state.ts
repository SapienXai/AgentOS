"use client";

import { useCallback, useState } from "react";

import type { ResetPreview, ResetStreamPhase, ResetTarget } from "@/lib/agentos/contracts";

export type MissionControlResetRunState = "idle" | "running" | "success" | "error";
export type MissionControlResetPreviewState = "idle" | "loading" | "ready" | "error";

export function useMissionControlResetState() {
  const [resetDialogTarget, setResetDialogTarget] = useState<ResetTarget | null>(null);
  const [resetPlanId, setResetPlanId] = useState<string | null>(null);
  const [resetConfirmationExpiresAt, setResetConfirmationExpiresAt] = useState<string | null>(null);
  const [resetPreviewState, setResetPreviewState] = useState<MissionControlResetPreviewState>("idle");
  const [resetPreview, setResetPreview] = useState<ResetPreview | null>(null);
  const [resetPreviewError, setResetPreviewError] = useState<string | null>(null);
  const [resetRunState, setResetRunState] = useState<MissionControlResetRunState>("idle");
  const [resetStatusMessage, setResetStatusMessage] = useState<string | null>(null);
  const [resetPhase, setResetPhase] = useState<ResetStreamPhase>("planning");
  const [resetOnboardingReady, setResetOnboardingReady] = useState(false);
  const [resetResultMessage, setResetResultMessage] = useState<string | null>(null);
  const [resetBackgroundLogPath, setResetBackgroundLogPath] = useState<string | null>(null);
  const [resetLog, setResetLog] = useState("");
  const [resetConfirmText, setResetConfirmText] = useState("");

  const resetResetDialogState = useCallback(() => {
    setResetPlanId(null);
    setResetConfirmationExpiresAt(null);
    setResetPreviewState("idle");
    setResetPreview(null);
    setResetPreviewError(null);
    setResetRunState("idle");
    setResetStatusMessage(null);
    setResetPhase("planning");
    setResetOnboardingReady(false);
    setResetResultMessage(null);
    setResetBackgroundLogPath(null);
    setResetLog("");
    setResetConfirmText("");
  }, []);

  return {
    resetDialogTarget,
    setResetDialogTarget,
    resetPlanId,
    setResetPlanId,
    resetConfirmationExpiresAt,
    setResetConfirmationExpiresAt,
    resetPreviewState,
    setResetPreviewState,
    resetPreview,
    setResetPreview,
    resetPreviewError,
    setResetPreviewError,
    resetRunState,
    setResetRunState,
    resetStatusMessage,
    setResetStatusMessage,
    resetPhase,
    setResetPhase,
    resetOnboardingReady,
    setResetOnboardingReady,
    resetResultMessage,
    setResetResultMessage,
    resetBackgroundLogPath,
    setResetBackgroundLogPath,
    resetLog,
    setResetLog,
    resetConfirmText,
    setResetConfirmText,
    resetResetDialogState
  };
}
