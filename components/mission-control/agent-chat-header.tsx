import type { ReactNode, Ref } from "react";
import { ChevronDown, Ellipsis, SquarePen } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { EmployeeAvatar } from "@/components/workforce/employee-avatar";
import type { AgentRecord } from "@/lib/agentos/contracts";
import { cn } from "@/lib/utils";
import { resolveAgentStatusDotTone } from "./node-visual-tones";

export type ChatNavigation = {
  back?: ReactNode;
  controls?: ReactNode;
  close?: ReactNode;
  actions?: ReactNode;
};

export function AgentChatHeader({ agent, name, navigation, headingRef, conversation, onCreate, children }: {
  agent: AgentRecord;
  name: string;
  navigation?: ChatNavigation;
  headingRef?: Ref<HTMLHeadingElement>;
  conversation: ReactNode;
  onCreate: () => void;
  children: ReactNode;
}) {
  return (
    <header className="chat-heading">
      {navigation?.back}
      {navigation && (
        <div className="relative shrink-0">
          <EmployeeAvatar agent={agent} name={name} className="size-10 rounded-full" />
          <span role="img" aria-label={agent.status} title={agent.status}
            className={cn("absolute bottom-0 right-0 size-3 rounded-full border-2 border-background", resolveAgentStatusDotTone(agent.status))} />
        </div>
      )}
      <div className="min-w-0 flex-1">
        {navigation && <h2 ref={headingRef} tabIndex={-1} title={name} className="truncate text-base font-semibold tracking-tight outline-none">{name}</h2>}
        <div className="relative flex w-fit max-w-full items-center">
          {conversation}
          <ChevronDown className="pointer-events-none absolute right-0 size-3.5 text-muted-foreground" aria-hidden />
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        <Button type="button" size="icon" variant="ghost" aria-label="New chat" title="New chat" onClick={onCreate}>
          <SquarePen aria-hidden className="size-[17px]" />
        </Button>
        {navigation?.controls}
        <Dialog>
          <DialogTrigger asChild>
            <Button type="button" size="icon" variant="ghost" aria-label="Chat options" title="Chat options"><Ellipsis aria-hidden /></Button>
          </DialogTrigger>
          <DialogContent className="max-w-sm gap-2 rounded-2xl">
            <DialogTitle>Chat options</DialogTitle>
            <DialogDescription className="break-words">{name}</DialogDescription>
            <div className="grid gap-1 [&>*]:flex [&>*]:min-h-11 [&>*]:items-center [&>*]:justify-start [&>*]:gap-2 [&>*]:rounded-lg [&>*]:px-3 [&>*]:text-sm [&>*:hover]:bg-muted">
              {navigation?.actions}
              {children}
            </div>
          </DialogContent>
        </Dialog>
        {navigation?.close}
      </div>
    </header>
  );
}

export function ChatOption({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <DialogClose asChild><button type="button" disabled={disabled} className="disabled:opacity-50" onClick={onClick}>{children}</button></DialogClose>;
}
