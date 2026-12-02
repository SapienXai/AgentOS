import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { constants as osConstants } from "node:os";
import path from "node:path";
import process from "node:process";
import type { ChildProcess } from "node:child_process";

const AGENTOS_PACKAGE = "@sapienx/agentos";
const AGENTOS_ENTRY = path.join("bin", "agentos.js");
const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = process.platform === "win32"
  ? ["SIGTERM"]
  : ["SIGHUP", "SIGINT", "SIGTERM", "SIGQUIT"];

export type AgentOsTarget = {
  command: string;
  argsPrefix: readonly string[];
  source: "explicit" | "installed-package" | "path";
};

export type AgentOsStartOptions = {
  host?: string;
  open?: boolean;
  plain?: boolean;
  port?: string;
};

export type AgentOsStatusOptions = Pick<AgentOsStartOptions, "host" | "port">;

export type AgentOsDoctorOptions = AgentOsStatusOptions & {
  deep?: boolean;
  json?: boolean;
};

export function buildAgentOsStartArgs(options: AgentOsStartOptions, open = false): string[] {
  const args = ["start"];

  appendValue(args, "--port", options.port);
  appendValue(args, "--host", options.host);

  if (open || options.open) args.push("--open");
  if (options.plain) args.push("--plain");

  return args;
}

export function buildAgentOsStatusArgs(options: AgentOsStatusOptions): string[] {
  const args = ["status"];

  appendValue(args, "--port", options.port);
  appendValue(args, "--host", options.host);

  return args;
}

export function buildAgentOsDoctorArgs(options: AgentOsDoctorOptions): string[] {
  const args = ["doctor"];

  if (options.deep) args.push("--deep");
  if (options.json) args.push("--json");
  appendValue(args, "--port", options.port);
  appendValue(args, "--host", options.host);

  return args;
}

export function resolveAgentOsTarget(env: NodeJS.ProcessEnv = process.env): AgentOsTarget | null {
  const explicitPath = env.AGENTOS_BIN?.trim();
  if (explicitPath) return resolveFileTarget(explicitPath, "explicit");

  const installedPackageTarget = resolveInstalledPackageTarget();
  if (installedPackageTarget) return installedPackageTarget;

  const pathValue = env.PATH ?? (process.platform === "win32"
    ? Object.entries(env).find(([name]) => name.toLowerCase() === "path")?.[1]
    : undefined);
  return resolvePathTarget(pathValue);
}

export async function runAgentOsCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): Promise<number> {
  const target = resolveAgentOsTarget(env);

  if (!target) {
    console.error(
      env.AGENTOS_BIN
        ? "AgentOS CLI is unavailable. Set AGENTOS_BIN to an absolute path to the AgentOS executable or bin/agentos.js."
        : "AgentOS CLI is unavailable. Install the AgentOS CLI from https://agentos.sapienx.app/ or set AGENTOS_BIN to its absolute path."
    );
    return 127;
  }

  const child = spawn(target.command, [...target.argsPrefix, ...args], {
    env,
    shell: false,
    stdio: "inherit"
  });

  return waitForChild(child);
}

function appendValue(args: string[], flag: string, value: string | undefined): void {
  if (typeof value !== "string" || value.trim() === "") return;
  args.push(flag, value);
}

function resolveInstalledPackageTarget(): AgentOsTarget | null {
  try {
    const require = createRequire(import.meta.url);
    const packageJsonPath = require.resolve(`${AGENTOS_PACKAGE}/package.json`);
    const entryPath = path.resolve(path.dirname(packageJsonPath), AGENTOS_ENTRY);
    return isRegularFile(entryPath)
      ? { command: process.execPath, argsPrefix: [entryPath], source: "installed-package" }
      : null;
  } catch {
    return null;
  }
}

function resolvePathTarget(pathValue: string | undefined): AgentOsTarget | null {
  if (!pathValue) return null;

  const executableNames = process.platform === "win32"
    ? ["agentos.exe", "agentos.cmd", "agentos.js"]
    : ["agentos"];

  for (const directory of pathValue.split(path.delimiter)) {
    const absoluteDirectory = process.platform === "win32" ? directory.replace(/^"(.*)"$/, "$1") : directory;
    if (!path.isAbsolute(absoluteDirectory)) continue;

    for (const name of executableNames) {
      const target = resolveFileTarget(path.join(absoluteDirectory, name), "path");
      if (target) return target;
    }
  }

  return null;
}

function resolveFileTarget(filePath: string, source: AgentOsTarget["source"]): AgentOsTarget | null {
  if (!path.isAbsolute(filePath)) return null;

  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".js") return resolveNodeTarget(filePath, source);
  if (process.platform === "win32") {
    if (extension === ".cmd" && path.basename(filePath).toLowerCase() === "agentos.cmd") {
      const entry = resolveWindowsShim(filePath);
      return entry ? resolveNodeTarget(entry, source) : null;
    }
    if (extension !== ".exe") return null;
  }

  return isUsableFile(filePath) ? { command: filePath, argsPrefix: [], source } : null;
}

function resolveNodeTarget(entry: string, source: AgentOsTarget["source"]): AgentOsTarget | null {
  return isRegularFile(entry) ? { command: process.execPath, argsPrefix: [entry], source } : null;
}

function resolveWindowsShim(filePath: string): string | undefined {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > 8192) return undefined;
    const shim = readFileSync(filePath, "utf8");
    const directory = path.dirname(filePath);
    // npm and pnpm quote static targets relative to the shim directory.
    // Only resolve the package's canonical entry, including pnpm store layouts.
    const normalized = shim.replaceAll("/", "\\");
    for (const [, target] of normalized.matchAll(/"%(?:dp0%|~dp0)\\([^"%!\r\n]+)"/gi)) {
      if (path.isAbsolute(target) || /[:*?<>|]/.test(target)) continue;
      if (!/(?:^|\\)@sapienx\\agentos\\bin\\agentos\.js$/i.test(target)) continue;
      const entry = path.resolve(directory, target);
      if (isRegularFile(entry)) return entry;
    }

    // The release installer emits exactly this wrapper, including for a custom install root.
    const releaseEntry = /^@echo off\r?\nsetlocal\r?\nnode "([^"\r\n]+)" %\*\s*$/i.exec(shim)?.[1];
    if (releaseEntry && path.isAbsolute(releaseEntry) && /[\\/]package[\\/]bin[\\/]agentos\.js$/i.test(releaseEntry)) {
      return releaseEntry;
    }
  } catch {
    return undefined;
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isUsableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function waitForChild(child: ChildProcess): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;

    const forwardSignal = (signal: NodeJS.Signals) => {
      child.kill(signal);
    };

    const cleanup = () => {
      for (const signal of FORWARDED_SIGNALS) process.removeListener(signal, forwardSignal);
    };

    const settle = (code: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(code);
    };

    for (const signal of FORWARDED_SIGNALS) process.on(signal, forwardSignal);

    child.once("error", (error: NodeJS.ErrnoException) => {
      console.error(`AgentOS CLI could not start (${error.code ?? "spawn error"}). Check the installation or AGENTOS_BIN.`);
      settle(error.code === "ENOENT" ? 127 : 126);
    });
    child.once("close", (code, signal) => {
      if (typeof code === "number") {
        settle(code);
        return;
      }

      settle(signal ? 128 + osConstants.signals[signal] : 1);
    });
  });
}
