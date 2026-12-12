"use client";

import { toast } from "sonner";

import { useInstanceProtection } from "@/components/auth/instance-protection-provider";
import { Button } from "@/components/ui/button";

export function OperatorSignOut() {
  const { signOut } = useInstanceProtection();
  return (
    <Button type="button" onClick={() => void signOut().catch(() => toast.error("AgentOS could not sign out."))}>
      Sign out
    </Button>
  );
}
