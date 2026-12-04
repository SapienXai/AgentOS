# Native app connections on Mission Control

AgentOS owns employee and workspace selection, operator actions, and the canvas projection. OpenClaw owns browser profiles, channel accounts, routing, native tool policy, and session execution. Secure Browser contributes the existing task-scoped account lease and the native browser policy plugin enforces it.

## Decisions

| Existing surface | Native contract | Observed on Gateway 2026.12.2 | Decision |
| --- | --- | --- | --- |
| Browser Profiles | `browser.request` lists profiles. Host Chrome bootstrap uses the public `browser extension setup` CLI | The managed profile reported open tabs. The existing-session profile reported zero tabs. The Chrome extension profile reported no tabs, and host inspection returned `native_host_missing` | Reuse runtime profile discovery. Adapt official host inspection and explicit host-only preparation. Leave personal Chrome as a shared, owner-trusted profile until the operator pairs it. |
| Telegram Connections | OpenClaw channel setup, account status, directory and native bindings | The test Gateway listed no connected Telegram account. A bot and a test group are required for a live routing check | Reuse the employee's native route editor and its independent access checks. Project exact bound account IDs to group the logos. |
| Signed-in Gmail | Existing Secure Browser account, provider verification, task binding and browser policy plugin | Secure Browser reported no typed dispatch, Live View, or takeover support on the tested Gateway. PlaceDJ had no verified Gmail browser account | Reuse manual Live View sign-in and the typed browser-account task path when all required capabilities are supported. Show this connection as Gmail via browser. |
| Gmail API or MCP | `gog` skill eligibility, OpenClaw MCP server configuration and per-employee effective tools | `gog` is ineligible on the tested manager because its executable is absent. No scoped Gmail MCP connection was demonstrated | Open the existing MCP manager for a configured native server. Setup availability is independent of verified email access. Gmail Pub/Sub is an event trigger. |
| Legacy browser login targets | Existing login target and account access policy metadata | A login target records an operator workflow. It contains no provider authentication evidence | Keep the legacy management surface. Remove its app wires from the canvas. |
| Legacy pre-dispatch browser account approval | Existing native approval integration covers sensitive actions within a bound task | The legacy approval-required dispatch has no verified native continuation path in this installation | Keep the existing fail-closed boundary. Use the separately authorized Secure Browser path and retain its native action approvals. |

## Canvas states

The app picker targets the current employee. A routed channel uses its exact OpenClaw account IDs and health, and a browser account requires verified provider authentication and explicit employee access. The browser string carries activity only when the current workspace and employee task, live lease, and browser tool evidence correlate. The channel string carries activity only with native active-session and exact delivery account evidence. Missing evidence stays inactive. Account login, employee access and task authorization are separate operations.

Chrome preparation requires an authenticated Gateway operator on the same host. Chrome still owns extension installation, approval, and tab sharing. Selected tabs limits the extension to its tab group. A shared Chrome profile does not create a workspace-scoped account. The browser account inspector changes one employee grant atomically in the existing owner-scoped policy. Whole-account disconnect remains in Accounts and can affect other employees.

Sources: [browser profiles](https://docs.openclaw.ai/tools/browser/profiles), [Chrome extension](https://docs.openclaw.ai/tools/chrome-extension), [Telegram setup](https://docs.openclaw.ai/channels/telegram/setup), [native routing](https://docs.openclaw.ai/channels/channel-routing), [MCP](https://docs.openclaw.ai/tools/mcp), [Gmail event integration](https://docs.openclaw.ai/automation/cron-jobs/gmail).

The host CLI on the operator shell reported `2026.12.1`. The running Gateway and its managed CLI reported `2026.12.2`.

Brand assets: [Chrome](https://www.google.com/images/icons/product/chrome-48.png), [Gmail](https://www.gstatic.com/images/branding/product/1x/gmail_48dp.png).
