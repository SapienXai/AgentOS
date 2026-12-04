import { BookOpen, BriefcaseBusiness, Link2, MessageCircle, Sparkles } from "lucide-react";

export const managerSetupTopics = [
  {
    id: "brief",
    title: "Learn the project",
    description: "Build the project brief together",
    icon: BookOpen,
    starter: "Check docs/brief.md and help me build our project brief. Briefly tell me what you know and ask for the one detail or document you need first."
  },
  {
    id: "accounts",
    title: "Connect accounts",
    description: "Find the first connection we need",
    icon: Link2,
    starter: "Which connection do we need next? Check what is already available, tell me why the first missing account matters, and give me one secure setup step."
  },
  {
    id: "capabilities",
    title: "Equip for growth",
    description: "Check the tools and skills we need",
    icon: Sparkles,
    starter: "What tools and skills do you need for our next goal? Check what you already have and ask me for the first action or approval you need."
  },
  {
    id: "specialist",
    title: "Hire a specialist",
    description: "Decide if a specialist would help",
    icon: BriefcaseBusiness,
    starter: "Do we need a specialist? Tell me what you can handle yourself, and ask for my decision before bringing anyone in."
  },
  {
    id: "first-task",
    title: "Start working",
    description: "Agree on the first task",
    icon: MessageCircle,
    starter: "Help me choose our first task. Check what is ready, then ask for the biggest missing prerequisite or propose one deliverable for me to confirm."
  }
] as const;

export type ManagerSetupTopic = typeof managerSetupTopics[number];
export type ManagerSetupRequest = { topic: ManagerSetupTopic; agentId: string; workspaceId: string };
