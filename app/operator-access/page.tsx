import { Card, CardContent, CardHeader } from "@/components/ui/card";

import { OperatorSignOut } from "./operator-sign-out";

export const metadata = { title: "Operator access · AgentOS" };

export default function OperatorAccessPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6 text-foreground">
      <Card className="w-full max-w-md">
        <CardHeader>
          <h1 className="font-display text-xl font-semibold">Operator access required</h1>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            This view includes shared OpenClaw runtime data. Sign in with an authorized operator account to open it.
          </p>
          <OperatorSignOut />
        </CardContent>
      </Card>
    </main>
  );
}
