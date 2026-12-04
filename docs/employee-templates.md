# Native employee templates

Open **Team → Add employee → Ready-made employee**. Growth Manager and System Monitor can **Join** an existing workspace on a local OpenClaw Gateway or create a dedicated workspace. Growth Manager reuses the workplace context. System Monitor also asks for approved service URLs, expected behavior, and a check interval. In either case an objective is optional.

ClawHub releases and uploaded archives use dedicated-workspace installation. For a shared hire, AgentOS combines the exact OpenClaw archive review with ordinary native employee creation. Reviewed compatible skills are added without replacing existing versions. A supported routine starts paused and isolated. Existing workspace instructions stay in place and native employee state stays outside the shared directory. Account access, effective session tools, and access to private files require separate verification.

OpenClaw 2026.12.1 Template Add rejects an existing workspace override. The **Join** path uses the existing native agent lifecycle after OpenClaw reviews the bundled archive. It configures the reviewed role instructions and tools without replacing the workplace's existing instructions. Native agent state stays in the directory assigned by OpenClaw. Join is available with a local Gateway and requires the shared workspace to be separate from native agent state. A conflicting skill version blocks the hire before agent creation. [Native Template Add contract](https://docs.openclaw.ai/cli/templates)

The existing manual form is available under **Custom employee**. **Create with AI** opens the existing workspace and team planner. A native hire creates a separate OpenClaw workspace. Choose the manual flow when the employee must join an existing workspace.

## Runtime capability matrix

| Capability | Owner and implementation | Compatibility |
| --- | --- | --- |
| ClawHub discovery and exact detail | Native `templates.catalog.search` and `templates.catalog.detail` | Installed `2026.11.10` exposed the surface and rejected access because Templates was disabled. Disposable `2026.12.1` returned catalog results and exact release detail. |
| Review and install | Native `templates.add.plan` and `templates.add.apply` with an exact agent ID and plan integrity | Catalog review uses `operator.read`. Archive review requires current `operator.admin` in `2026.12.1`. Apply requires `operator.admin`. |
| Gateway-local projects | Native `openclaw templates validate` and online local Add where supported | A Gateway-local path refers to its host. AgentOS browser import sends archive bytes and does not accept server paths. |
| Existing workspace adoption | Native inventory projection of the new agent and its workspace | Native Add chooses a new workspace. AgentOS uses existing Mission Control hydration and ordinary lifecycle. |
| Business configuration | Declarative AgentOS form fields written to native `USER.md` | AgentOS verifies the file by reading it back. No agent runtime or dependent account is created by the form. |
| Session capabilities | Native `tools.effective` for the native opening session | Bundled roles declare the tools each kind of work needs. The hire result reports tools available, missing, or unverified, and separately reports account access as unverified. Abilities shows the current session detail. |
| Routine scheduling and changes | Native template `automations` and existing Automations controls | Bundled schedules start paused. The optional one-run check uses each tool in the reviewed routine allowlist and a 240-second budget for Growth Manager or 120 seconds for System Monitor. The native job must return the reviewed tools and timeout. Verify the scheduled session’s result in Automations before enabling recurrence. |
| Draft, share, and publish | Native CLI authoring and OpenClaw’s `create-template` skill and review | Public sharing is a separate operator action. No user workspace or credentials are included in bundled packages. |
| Browser and inbox account authority | Existing Accounts and native session policy | Bundled Growth Manager starts with public research and workspace tools. Account-dependent work is action required until an isolated and authorized grant can be proved. |

AgentOS preserves the repository’s supported and recommended OpenClaw baseline of `2026.11.5` and Gateway SDK `2026.11.10`. Archive import requires a runtime that implements the upload source. An older or opted-out Gateway can reject the plan. AgentOS reports the rejection and keeps the existing routes available. Native employee installation and cron ran on a disposable 2026.12.1 Gateway. The existing Tasks projection could not use `tasks.list` on either the active 2026.11.10 Gateway or disposable 2026.12.1. Compatibility intake and migration certification are required before changing the recommended runtime.

A review is short-lived, bound to the authenticated AgentOS actor and native connection, and used once. A lost response can be checked against the planned agent ID and workspace. If AgentOS or the Gateway restarts, inspect that ID in Team or native OpenClaw before starting a fresh hire. A retained partial agent should be resumed through its existing workspace and native conversation.

Mission submission and continuation use the native turn budget. The 30-second AgentOS transport timeout bounds admission. OpenClaw separately owns the execution deadline and run result. AgentOS reconciles mission activity with the admitted session and its transcript while native task inventory is unavailable.

Growth Manager 2.0 adds native workspace skills for product knowledge, distribution qualification and operational reconciliation. It installs one bounded, research-only routine. Existing employees retain their exact template, history and schedule. Hire 2.0 in its dedicated workspace, copy only approved business facts and the opportunity ledger, review the new evidence and schedule, then decide whether to retire the original worker through Team. Browser and inbox work continues to require effective tools and a verified, task-authorized account through the existing Accounts and task flow.

## Author or add a role

1. Run `openclaw templates create ./my-role --name my-role --agent-id my-role`.
2. Put portable behavior in the `CLAW.md` body. Define native tools, files, exact dependency versions, and routines in its frontmatter. Use a narrow native tool policy. Keep routines paused if they need operator context or authorization before execution.
3. Run `openclaw templates validate ./my-role` and `openclaw templates dev ./my-role`. Build a portable archive with `openclaw templates build ./my-role --out ./my-role.tgz`.
4. Import the archive in the hiring dialog. For a bundled role, add the source directory and native-built archive to `employee-templates/`. Add a card to `employee-templates/catalog.json` using existing field descriptors (`text` by default, `url`, `urls`, or `textarea`). Use a bounded numeric descriptor with a native routine ID for editable interval fields. Declare the effective tool IDs needed for the role. The same form renders and validates every bundled role.
5. To prepare a reusable draft from an existing employee, use OpenClaw’s `create-template` skill and private review. Include only portable instructions and explicitly approved dependencies. Remove personal history, workspace memory, customer data, tokens, browser state, and account identifiers. Have the owner inspect the exact archive before sharing.

Build into a fresh archive and replace the old artifact after validating changes. The source and archive version must match. Deployment traces the bundled archives as server files.

## Reproduce browser and native certification

Run the command below against an isolated npm installation of OpenClaw 2026.12.1 with its platform dependencies.

```sh
OPENCLAW_EMPLOYEE_TEMPLATE_PACKAGE=/absolute/path/to/openclaw \
  pnpm exec node scripts/openclaw-employee-template-certification.mjs
```

The script launches disposable loopback services, creates an authenticated fixture owner, and exercises Chrome using AgentOS and the real Gateway. A deterministic model fixture drives the monitor through the real native web fetch and workspace tools. The script verifies exact catalog discovery, archive hiring, replay protection, native cron completion, employee isolation, and restart persistence. Set `AGENTOS_EMPLOYEE_TEMPLATE_CHROME` to use an installed Chrome executable or use the Playwright Chromium installation. Screenshots and logs are written to the printed evidence directory.

The shared-role check replays the confirmed hire, rejects a change to the reviewed placement, compares all three installed skills against a dedicated native installation, and verifies shared memory retrieval after restarting the Gateway. During development, the browser test caught a placement field leaking into dedicated-workspace form data and a mismatch with the wrapped `cron.add` receipt. The final run passed both paths. The model fixture does not establish live account, media, delegation, or submission acceptance.

Primary contracts. [OpenClaw Agents and Templates](https://docs.openclaw.ai/concepts/agents-and-templates), [OpenClaw template CLI](https://docs.openclaw.ai/cli/templates), [OpenClaw 2026.12.1](https://docs.openclaw.ai/releases/2026.12.1).
