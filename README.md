<div align="center">
  <img src="public/assets/screenshots/hero.jpeg" alt="AgentOS digital workforce operating interface" width="100%" />

<h1 style="font-size:3.75rem; line-height:0.95; margin:0 0 0.25rem;">
  <strong>Agent<span style="color:#d7263d;">OS</span></strong>
</h1>

<p style="font-size:1.45rem; line-height:1.15; margin:0 0 0.35rem;"><strong>Build your AI workforce.</strong></p>
<p style="font-size:1.15rem; line-height:1.15; margin:0 0 0.85rem;"><strong>Run it like a company.</strong></p>

<p>
  AgentOS is an open-source operating layer for building and running teams of digital workers.
  Create workspaces, give workers context and tools, assign real work, inspect execution, and scale autonomy with human oversight.
</p>

<p>
  Powered by <a href="https://github.com/openclaw/openclaw"><strong>OpenClaw</strong></a> as the agent runtime.
  AgentOS turns its underlying capabilities into a coherent system for people operating AI teams.
</p>

<p>
  <a href="https://agentos.sapienx.app/"><strong>Website</strong></a>
  ·
  <a href="https://youtu.be/ribFHZuKRos"><strong>Watch Demo</strong></a>
  ·
  <a href="#get-started-in-5-minutes"><strong>Get Started</strong></a>
  ·
  <a href="#what-agentos-does"><strong>Features</strong></a>
  ·
  <a href="#how-it-works"><strong>Architecture</strong></a>
  ·
  <a href="#development"><strong>Development</strong></a>
</p>

<p align="center">
  <a href="https://nextjs.org" target="_blank" rel="noreferrer" title="Next.js">
    <img src="https://cdn.simpleicons.org/nextdotjs/000000" alt="Next.js" height="18" />
  </a>
  &nbsp;
  <a href="https://react.dev" target="_blank" rel="noreferrer" title="React">
    <img src="https://cdn.simpleicons.org/react/61DAFB" alt="React" height="18" />
  </a>
  &nbsp;
  <a href="https://www.typescriptlang.org" target="_blank" rel="noreferrer" title="TypeScript">
    <img src="https://cdn.simpleicons.org/typescript/3178C6" alt="TypeScript" height="18" />
  </a>
  &nbsp;
  <a href="https://github.com/openclaw/openclaw" target="_blank" rel="noreferrer" title="OpenClaw">
    <img src="public/assets/openclaw.png" alt="OpenClaw" height="18" />
  </a>
  &nbsp;
  <a href="https://pnpm.io" target="_blank" rel="noreferrer" title="pnpm">
    <img src="https://cdn.simpleicons.org/pnpm/F69220" alt="pnpm" height="18" />
  </a>
</p>

</div>

## The operating layer for digital workers

Running one AI agent is easy.

Running many agents across real projects, accounts, models, schedules, files, and approval boundaries is an operating problem.

AgentOS gives a human operator one place to:

- create and organize digital workers;
- give each worker identity, context, memory, policies, tools, and model access;
- assign immediate, scheduled, recurring, or one-off work;
- inspect live activity, transcripts, outputs, token usage, and created files;
- connect workspaces to channels and browser-based accounts;
- review system health, capabilities, fallbacks, and failures;
- keep humans in control of sensitive actions.

The goal is not another chat interface. It is a practical operating system for AI-native work.

## Why AgentOS

AI agents are becoming cheaper, more capable, and more persistent. The next bottleneck is no longer generating a response. It is designing and operating the organization around them.

Digital workers need more than prompts:

- **Structure** — clear workspaces, roles, goals, and ownership.
- **Context** — project files, memory, policies, accounts, and operating instructions.
- **Execution** — models, tools, channels, automations, and real runtime access.
- **Coordination** — tasks, handoffs, schedules, shared visibility, and recoverable state.
- **Control** — approvals, diagnostics, auditability, and human intervention.

AgentOS is being built for that layer: the place where a person can turn individual agents into a functioning digital team.

## Product tour

<table>
  <tr>
    <td valign="top" width="50%">
      <img src="public/assets/screenshots/1.jpeg" alt="AgentOS guided launchpad" width="100%" />
      <strong>Launchpad</strong><br />
      Prepare OpenClaw, connect a model, and create the first workspace without starting from a blank terminal.
    </td>
    <td valign="top" width="50%">
      <img src="public/assets/screenshots/2.jpeg" alt="AgentOS workforce overview" width="100%" />
      <strong>Workforce overview</strong><br />
      See workspaces, workers, tasks, runtimes, and health from one operator surface.
    </td>
  </tr>
  <tr>
    <td valign="top" width="50%">
      <img src="public/assets/screenshots/3.jpeg" alt="AgentOS digital worker builder" width="100%" />
      <strong>Digital worker builder</strong><br />
      Create workers from presets or from scratch, then define identity, policies, model, heartbeat, and access.
    </td>
    <td valign="top" width="50%">
      <img src="public/assets/screenshots/4_1.jpeg" alt="AgentOS direct worker conversation" width="100%" />
      <strong>Direct worker conversations</strong><br />
      Guide a worker, request status, resolve blockers, and turn intent into action.
    </td>
  </tr>
  <tr>
    <td valign="top" width="50%">
      <img src="public/assets/screenshots/5.jpeg" alt="AgentOS model setup" width="100%" />
      <strong>Models and providers</strong><br />
      Connect providers, discover available models, and verify readiness from the same interface.
    </td>
    <td valign="top" width="50%">
      <strong>Workspace Manager</strong><br />
      Start with a project name or brief and one OpenClaw-powered manager. Give the manager work from the Mission Control canvas.
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="public/assets/screenshots/7.jpeg" alt="AgentOS workspace channels and surfaces" width="100%" />
      <strong>Connected work surfaces</strong><br />
      Bring channels, integrations, accounts, and automations into the workspace where the team operates.
    </td>
  </tr>
</table>

## Get started in 5 minutes

### Deploy on Railway

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template/agentos-1?utm_medium=integration&utm_source=button&utm_campaign=agentos)

AgentOS includes a production-oriented Railway deployment path that runs AgentOS and the pinned OpenClaw Gateway in the public application service and runs interactive Chromium in a separate private `browser-worker` service. The deployment provisions one persistent `/data` volume for AgentOS/OpenClaw state and a second dedicated `/data` volume for Chromium profiles, keeps the Gateway on container loopback, initializes Instance Protection from the username and password supplied during deployment, and waits for the private worker and Gateway before passing Railway's healthcheck. The Railway external supervisor owns the Gateway process lifecycle; AgentOS configures and observes OpenClaw through its native Gateway and can request a supervised Gateway restart through the lifecycle API without opening a host terminal.

The official published Railway template provisions both required volumes, generates the internal AgentOS, OpenClaw, and browser-worker secrets automatically, and wires the private worker URL through Railway private networking. The only required operator input is the initial administrator password. See [`docs/deploy-on-railway.md`](docs/deploy-on-railway.md) for the complete runtime, private-networking, and template update model.

After the first deployment:

1. Open the generated Railway domain and sign in with the initial admin credentials.
2. Connect a model/provider from AgentOS Setup Center.
3. Create the first workspace. AgentOS and OpenClaw state will persist across redeploys.

The initial password only creates the account when no Instance Protection state exists. Changing that Railway variable later does not reset or replace the administrator account; use AgentOS account settings to change credentials. After the first successful sign-in, you may remove `AGENTOS_INITIAL_ADMIN_PASSWORD` from Railway because the protected account is already stored on the volume.

### Install

The [AgentOS GitHub releases](https://github.com/SapienXai/AgentOS/releases) include checksum-verified CLI packages for macOS, Windows, and Linux. Use the shell installers below. The [downloads page](https://agentos.sapienx.app/download) links to manual Desktop Public Preview installers for Windows x64 and Linux x64 DEB.

The npm registry has its own version history. To install the version currently on that registry:

```bash
pnpm add -g @sapienx/agentos
# or
npm install -g @sapienx/agentos
```

The shell installers validate the CLI archive against its published SHA-256 checksum before installing it.

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/SapienXai/AgentOS/main/install.sh | bash
```

Windows PowerShell:

```powershell
iwr https://raw.githubusercontent.com/SapienXai/AgentOS/main/install.ps1 | iex
```

When the [AgentOS 0.11.1 release](https://github.com/SapienXai/AgentOS/releases/tag/agentos-v0.11.1) becomes available, use these commands to pin the GitHub CLI install to that version.

macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/SapienXai/AgentOS/main/install.sh | AGENTOS_VERSION=0.11.1 bash
```

Windows PowerShell:

```powershell
$env:AGENTOS_VERSION='0.11.1'; iwr https://raw.githubusercontent.com/SapienXai/AgentOS/main/install.ps1 | iex
```

### Start AgentOS

```bash
agentos start --open
```

Verify the local environment:

```bash
agentos status
agentos doctor --deep
```

Then:

1. Prepare OpenClaw and connect ChatGPT or another model provider.
2. Create a workspace with a name or brief. Add a website, repository, or project document if you have one.
3. Open Mission Control and select Learn the project or give the Workspace Manager a task. Use New workspace for another project.

If OpenClaw is already installed, AgentOS connects to the live Gateway and projects its real state. If OpenClaw is missing or unhealthy, AgentOS shows an explicit setup or unavailable state instead of presenting fake operational data.

### OpenClaw plugin

AgentOS also ships an official thin OpenClaw plugin through ClawHub. Install AgentOS separately, then install the plugin and use the native command surface:

```bash
openclaw plugins install clawhub:@sapienx/openclaw-agentos
openclaw agentos
openclaw agentos status
openclaw agentos doctor --deep
```

The plugin delegates to the canonical AgentOS CLI and does not embed a second AgentOS runtime. See [`docs/openclaw-agentos-plugin-release.md`](docs/openclaw-agentos-plugin-release.md) for compatibility, local verification, publication, and trusted-publisher details.

## What AgentOS does

### Build digital workers

- Create and edit workers with role presets such as `worker`, `setup`, `browser`, `monitoring`, and `custom`.
- Configure identity, model, heartbeat, file access, install scope, network policy, and operating instructions.
- Maintain OpenClaw-native workspace context through `AGENTS.md`, `SOUL.md`, `IDENTITY.md`, and optional `USER.md`; keep command guidance in `AGENTS.md` under `## Tools`, curated memory in `MEMORY.md`/`memory/`, and AgentOS project docs in `docs/`, `deliverables/`, and `skills/`. Heartbeat cadence is native OpenClaw agent configuration, not a workspace Markdown file.
- Start from presets, import existing setups, or build a worker from scratch.

### Organize real work

- Create project-backed workspaces instead of disposable chat threads.
- Dispatch missions to real OpenClaw agents.
- Create work that runs now, on a cron schedule, at an interval, or once at a future time.
- Inspect task history, retries, runtime state, transcripts, final output, warnings, token usage, and created files.
- Follow suggested work through the existing task cards, or ask the Workspace Manager directly. The Resources view brings project files, knowledge, connected accounts, and channels together.
- OpenClaw owns manager identity, inference, sessions, runtime tools, delegation, and approvals. AgentOS owns the workspace brief, suggestion placement, task projection, and operator controls. Where the Gateway supports delegated management, each persistent manager-initiated change requires native owner approval.

### Connect the workforce

- Discover and configure local or remote models through supported providers.
- Connect workspace surfaces such as Telegram, Discord, and Slack where supported by OpenClaw.
- Work with OpenClaw browser profiles and account targets through AgentOS access rules.
- Configure the Gateway endpoint and default workspace root.
- Accounts and browser profiles are an MVP bridge. OpenClaw does not yet expose typed browser-profile dispatch.
- Use native Gateway capabilities first; CLI fallback remains explicit and visible only where required.

### Operate with control

- Inspect Gateway health, protocol compatibility, auth state, scopes, models, sessions, channels, skills, approvals, and supported methods.
- Review native versus fallback execution instead of hiding degraded paths.
- Apply Gateway config changes with concurrency protection and secret redaction.
- Surface repair is preview-first.
- Use update preflight, compatibility decisions, postflight checks, and rollback metadata for safer OpenClaw updates.
- `requires_approval` account access rules are intentionally blocked until approval dispatch exists.
- Keep risky or unsupported actions blocked rather than pretending they are available.

## How it works

```mermaid
flowchart TD
    Human["Human operator"] --> AgentOS["AgentOS<br/>digital workforce operating layer"]
    AgentOS --> OpenClaw["OpenClaw<br/>agent runtime and orchestration kernel"]
    OpenClaw --> Runtime["Models, tools, channels, automations, agents"]
```

### Responsibilities

| Layer | Responsibility |
| --- | --- |
| Human operator | Sets direction, reviews work, approves sensitive actions, and steers the organization |
| AgentOS | Organizes workers and workspaces, presents live state, dispatches work, and provides control and diagnostics |
| OpenClaw | Owns the Gateway, agent runtime, models, sessions, channels, automations, and execution primitives |
| Models and tools | Perform reasoning and tool-backed work |

### Runtime architecture

```mermaid
flowchart LR
    UI["AgentOS UI"] --> API["Next.js App Router and API routes"]
    API --> APP["Application services"]
    APP --> ADAPTER["OpenClaw adapter<br/>compatibility boundary"]
    ADAPTER --> CLIENT["Gateway-first client"]
    CLIENT --> GATEWAY["OpenClaw Gateway RPC<br/>and WebSocket events"]
    CLIENT --> CLI["Explicit CLI fallback"]
    GATEWAY --> STATE["Agents, models, sessions,<br/>channels, approvals, config"]
    CLI --> STATE
    APP --> FS["Workspace filesystem<br/>and AgentOS sidecar state"]
    API --> STREAM["SSE snapshot stream"]
    STREAM --> UI
```

AgentOS does not replace OpenClaw. OpenClaw is the kernel; AgentOS is the human operating layer above it.

OpenClaw remains the source of truth for Gateway state and execution. AgentOS reads that state, normalizes it into an operator-facing snapshot, and translates UI actions into native Gateway calls, documented CLI fallbacks, or real filesystem changes.

## Operations and scheduled work

The Operations surface projects OpenClaw's cron runtime into an operator console.

- OpenClaw remains the source of truth for job definitions, execution, retries, run history, sessions, and restart recovery.
- AgentOS stores only bounded operator metadata, safety decisions, and audit information under `.mission-control/operations/`.
- Native cron methods are used only when the Gateway advertises them.
- Planner automations and Operations share the same OpenClaw scheduler; AgentOS does not introduce a second hidden scheduler.
- Unsupported controls, including capabilities not exposed by the current OpenClaw RPC, remain visibly unavailable.

## Local-first security

AgentOS supports trusted operator machines and an explicitly configured hosted deployment.

- The packaged launcher binds locally, generates an API token, starts AgentOS with authentication, and opens an authenticated local URL.
- API routes are protected before route handlers run.
- Remote operator access remains disabled by default. With Instance Protection enabled, the owner can approve exact HTTPS addresses or allow HTTPS on the host's private IPv4 addresses in **Settings → Access** while signed in on localhost. Operators may also configure exact HTTPS origins with `AGENTOS_TRUSTED_OPERATOR_ORIGINS`.
- Remote Gateway URLs are blocked by default unless `AGENTOS_ALLOW_REMOTE_GATEWAY_URL=1` is explicitly enabled.
- Sensitive values are redacted from diagnostics and compatibility reports.
- Local auth and config files use owner-only permissions where applicable.
- Source and package installs should not be exposed publicly without an external network boundary, access policy, and monitoring. The Railway deployment uses Instance Protection, exact same-origin mutation checks, generated internal tokens, and a loopback-only OpenClaw Gateway as its minimum hosted boundary.

For a custom intentionally remote operator deployment, configure a strong API token and an exact, comma-separated HTTPS origin allowlist:

```bash
AGENTOS_API_TOKEN=<secret>
AGENTOS_TRUSTED_OPERATOR_ORIGINS=https://agentos.example.com
```

Wildcards, HTTP origins, paths, query strings, and fragments are rejected. Keep AgentOS behind HTTPS and an authenticated reverse proxy, and preserve the public `Host`, `Origin`, `X-Forwarded-Host`, and `X-Forwarded-Proto` values. Origin allowlisting is an additional mutation boundary, not a substitute for authentication. Railway's generated `RAILWAY_PUBLIC_DOMAIN` is accepted automatically as one exact HTTPS operator origin; custom domains must still be listed explicitly.

When Instance Protection is enabled, each trusted browser or mobile device can sign in with the configured username and password. The signed Instance Protection session authenticates subsequent API requests, so new devices do not need an `#agentos_token` bootstrap URL. The API token remains required while Instance Protection is disabled and for initial protected-instance setup.

**Settings → Access** stores managed approvals with Instance Protection. Server-configured addresses are displayed as read-only. Removing a managed address stops subsequent protected requests from it unless the server or local-network policy also allows it. A tunnel or custom domain must route to this instance over an HTTPS endpoint and preserve its browser-facing hostname and protocol in the proxy headers. For internet-facing endpoints, configure access control on the proxy or tunnel as well.

For local network access, run AgentOS on loopback behind an HTTPS reverse proxy bound to the host's private address. Use a certificate that covers that IP and is trusted by the phone. The switch approves HTTPS on port 443 by default. Set `AGENTOS_LAN_HTTPS_PORT` to the proxy's port if it differs. For example, with `AGENTOS_LAN_HTTPS_PORT=8443 pnpm dev --hostname 127.0.0.1`, a Caddy proxy for a host at `192.168.1.124` can use:

```caddyfile
https://192.168.1.124:8443 {
  bind 192.168.1.124
  tls internal
  reverse_proxy 127.0.0.1:3000
}
```

Trust the Caddy local CA certificate on your phone before opening the link or scanning the QR code. Open **Settings → Access** at `http://localhost:3000` to turn on local network access. Keep the plain HTTP upstream bound to loopback and leave the private HTTPS port unforwarded on the router. For external hostnames, prefer a built AgentOS server so Next.js development-only asset and hot-reload origin rules do not affect mobile access.

#### Private remote access with Tailscale

Tailscale is optional. Install it on the AgentOS host and on the devices that need access. Connect them to the same tailnet and enable MagicDNS and HTTPS Certificates in Tailscale. Leave the host and AgentOS running and signed in to Tailscale.

1. Start AgentOS on an explicit, stable IPv4 loopback port. For example, after `pnpm build`, run `pnpm start --hostname 127.0.0.1 --port 3000`. Keep this port dedicated to AgentOS while its Serve route is enabled.
2. Set up Instance Protection and sign in as the owner from the host. In **Settings → Access → Remote Access — Tailscale**, choose **Enable remote access** and wait for the status check.
3. Open the reported HTTPS link or scan the QR code on another Tailscale device. Sign in with your AgentOS account. AgentOS checks HTTPS from the host. Test the link from the phone to confirm its separate network path and access policy.
4. Use **Disable remote access** to revoke AgentOS sign-in at the managed address and remove its Serve route. If Tailscale is disconnected, reconnect and retry removal. Disable the route before changing AgentOS’s listening port or turning off Instance Protection.

AgentOS reads status with the official Tailscale CLI. Managed changes use the daemon’s Serve configuration revision so concurrent changes and existing OpenClaw, Funnel, and third-party routes are preserved. Tailscale owns HTTPS and connectivity. The feature does not configure the OpenClaw Gateway, Tailscale network policy, or public exposure.

Managed operations require a Tailscale installation with an accessible native daemon socket and a supported Serve configuration revision. AgentOS supports the normal socket for Linux, the open-source macOS daemon, and the protected Windows daemon pipe where the AgentOS process has permission. macOS GUI variants and other installations without a supported socket can use Tailscale Serve manually. Inspect `tailscale serve status`, choose an unused HTTPS port, and follow the [official Serve guide](https://tailscale.com/docs/reference/tailscale-cli/serve) with your AgentOS loopback target. Add the resulting HTTPS address under **Trusted HTTPS addresses**. If the desktop app assigns a new port on each launch, use AgentOS CLI or a source server on a fixed port for persistent remote access.

OpenClaw’s [native Tailscale integration](https://docs.openclaw.ai/gateway/tailscale) separately publishes the Gateway and its Control UI. AgentOS manages only its web UI route.

To verify your setup from a phone, sign in, reload to check the session, and try a streamed chat, a task in Mission Control, and a Knowledge file. Switch the phone from Wi-Fi to cellular with Tailscale connected and reopen the same link. Restart the AgentOS host, reopen the link again, then disable remote access from the host and confirm that the phone’s existing session can no longer use that address.

Several operations spawn local processes, inspect transcript files, or write to workspace directories. This makes the current release suitable for operator workstations and persistent trusted hosts, including the documented Railway container, but not serverless-only deployment. Desktop-only actions such as revealing a host file in Finder do not become remote desktop features on Railway.

## Compatibility

AgentOS `0.11.1` is the engineering candidate. Start with a clean AgentOS
installation and keep any existing OpenClaw files and workspaces in place.

OpenClaw development target: [exact stable version](lib/openclaw/runtime-target.json). When OpenClaw is absent, clean setup discovers the latest stable release on npm and installs the exact version the owner approves. Existing installations stay under their owner’s control. Production release eligibility is checked separately.

All supported installations also require:

- Node.js 24.22.1+ or 26.12.1+ (Node 26.12.1+ is recommended);
- a reachable Gateway with valid local authentication;
- at least one ready model for real mission execution.

`agentos doctor --deep` is the release-readiness diagnostic. Run it before assigning real work:

```bash
agentos doctor --deep
```

Useful contributor checks:

```bash
pnpm openclaw:compat
AGENTOS_RUNTIME_SMOKE=1 pnpm smoke:runtime-golden
```

The runtime golden-path smoke dispatches real OpenClaw work. Run it only on a trusted operator machine with Gateway authentication, scopes, model credentials, and writable runtime state ready.

Release Watch discovers official OpenClaw releases and records their compatibility and dependency-audit evidence. The [Single Certified Runtime policy](docs/openclaw-single-certified-runtime.md) defines the requirements for approval and promotion.

### Safe OpenClaw updates

AgentOS releases use one OpenClaw development target in [runtime-target.json](lib/openclaw/runtime-target.json). To advance it, verify the official stable npm runtime and both Gateway SDK packages, upstream source identity and schema versions, and the multi-platform OCI digest. Update the descriptor, run `pnpm openclaw:sync`, and run `pnpm openclaw:check-target` to verify the derived pins and lockfile. Production promotion requires independently verified certification and acceptance for the exact target.

AgentOS does not assume that the newest detected OpenClaw build is automatically safe.

The Update Center classifies versions as:

- `certified` — allowed through the normal update path after preflight;
- `candidate` — visible with explicit operator opt-in;
- `unknown` — available only through advanced risk acceptance;
- `blocked` — disabled with a compatibility reason or required AgentOS upgrade.

Preflight checks version requirements, Gateway reachability, protocol compatibility, native method coverage, fallback surfaces, config support, model readiness, pending scope issues, and rollback metadata before mutation.

## Current status

AgentOS already supports:

- guided OpenClaw and model onboarding;
- workspace creation and project scaffolding;
- worker creation, editing, presets, and policies;
- Gateway-first mission dispatch;
- direct worker chat;
- runtime, transcript, task, and file inspection;
- live Gateway event projection where supported;
- scheduled and recurring operations;
- diagnostics, capability visibility, auth recovery, reset, and update flows;
- accounts and browser-profile access rules with clearly surfaced runtime limitations;
- packaged installation for macOS, Linux, and Windows.

Some boundaries remain intentionally explicit:

- account-target browser dispatch is an MVP bridge until OpenClaw exposes typed browser-profile dispatch;
- `requires_approval` account tasks stay blocked until approval dispatch is available;
- some recovery and unsupported operations still require visible CLI fallback;
- remote and multi-host management is not yet the primary deployment model.

## Development

### Prerequisites

- Node.js 24.22.1+ or 26.12.1+ (Node 26.12.1+ is recommended)
- `pnpm`
- OpenClaw installed locally and available on `PATH`

For a non-standard OpenClaw installation:

```bash
export OPENCLAW_BIN=/absolute/path/to/openclaw
```

### Run locally

```bash
pnpm install
pnpm dev
```

Open the URL printed by Next.js, usually `http://localhost:3000`.

### Quality checks

```bash
pnpm lint
pnpm typegen
pnpm typecheck
pnpm test
pnpm build
pnpm check:release
pnpm smoke:agentos-package
```

For a real local release rehearsal, follow [`docs/agentos-clean-install-smoke-checklist.md`](docs/agentos-clean-install-smoke-checklist.md).

### Package and release

`packages/agentos/package.json` is the published CLI version source.

```bash
pnpm check:release
pnpm smoke:agentos-package
pnpm check:production-release --plan
```

Run **Release AgentOS** to build and verify artifacts. Dispatch **Publish AgentOS** on `main` to publish the platforms that passed their acceptance checks. The workflow requires passing main CI, matching production evidence, the original artifact checksum, and the `agentos-public-release` environment. It creates the release tags from the certified source commit. Desktop Public Preview installers are distributed separately from the stable Desktop updater. See the [0.11.0 release notes](docs/release-notes-agentos-0.11.0.md).

The release workflow builds and smoke-tests packages for:

- macOS Apple Silicon;
- macOS Intel;
- Linux x64;
- Windows x64.

## Repository map

```text
app/                         Next.js routes and API surfaces
components/mission-control/  Main operator interface
components/operations/       Workers, jobs, models, and operational views
hooks/                       Client data and workflow hooks
lib/agentos/                 AgentOS application, policy, and integration layers
lib/openclaw/                Gateway client, adapters, compatibility, domains, and state
packages/agentos/            CLI launcher and distributable package
scripts/                     Compatibility, browser, package, and runtime smoke checks
tests/                       Unit, integration, compatibility, and security tests
docs/                        Architecture, migration, release, and operational documentation
```

Some internal files still use the legacy `mission-control` name.

## Roadmap

The direction is larger than managing isolated agents. AgentOS is moving toward persistent digital organizations that can operate continuously while remaining understandable and controllable by people.

Current priorities include:

- stronger worker-to-worker coordination and handoffs;
- durable approval history and audit trails;
- richer recurring workflows and operational recovery;
- multi-user identity, permissions, and workspace isolation;
- remote and multi-host OpenClaw management;
- deeper channel, integration, and account execution;
- long-term worker memory, performance, cost, and reliability analytics;
- company-level views above individual workspaces.

## Contributing

Contributions are welcome.

Please keep changes aligned with the core principles:

- build real OpenClaw-backed behavior instead of front-end-only simulations;
- make degraded or unsupported states explicit;
- protect local credentials, files, and operator control;
- keep compatibility boundaries stable as OpenClaw evolves;
- use concise English copy and commit messages;
- run the relevant quality checks before opening a pull request.

Open an issue for design discussions or submit a pull request for focused improvements.

## License

MIT
