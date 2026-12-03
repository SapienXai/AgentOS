import catalog from "@/employee-templates/catalog.json";

export type EmployeeTemplateField = {
  id: string;
  label: string;
  kind?: "url" | "urls" | "textarea" | "number";
  required?: boolean;
  hint?: string;
  initial?: string;
  routineInterval?: { id: string; min: number; max: number };
};

export type EmployeeTemplate = {
  id: string;
  name: string;
  summary: string;
  portrait: string;
  tools: string[];
  connections?: string;
  fields: EmployeeTemplateField[];
};

export const EMPLOYEE_TEMPLATES = catalog as EmployeeTemplate[];

export type EmployeeTemplateSource =
  | { kind: "bundled"; id: string }
  | { kind: "clawhub"; packageName: string; version: string }
  | { kind: "archive"; archiveBase64: string };

export type EmployeeTemplateReview = {
  reviewId: string | null;
  agentId: string;
  packageName: string;
  version: string;
  integrity?: string;
  actions: { kind: string; id: string; action: string }[];
  files: { path: string; content?: string }[];
  manifest?: string;
  tools: string[];
  routineTools: string[];
  schedules: { id: string; enabled: boolean; schedule: string }[];
  blockers: string[];
  warnings: string[];
  plugins: { name: string; capabilities: string[] }[];
  needsDependencyConsent: boolean;
  canActivateRoutines: boolean;
};

export type EmployeeHireResult = {
  state: "complete" | "partial" | "uncertain" | "installing" | "conflict";
  agentId: string;
  visible: boolean;
  messages: string[];
};
