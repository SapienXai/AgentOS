# Native connector catalog coverage

The Connect apps sheet reuses the Mission Control dialog, agent channel flow, browser account access and MCP manager. OpenClaw owns discovery, state, credentials, setup and execution. AgentOS projects friendly metadata and checks the employee’s exact native route or verified browser account before showing Ready. Unknown provider links stay in the catalog until OpenClaw supplies an exact match.

## Runtime evidence

- The managed local Gateway and its launcher reported OpenClaw `2026.12.2` (`8c9b2cb`). The operator shell and AgentOS host CLI resolved `2026.12.1` (`6a27c35`). Both host channel lists returned the same 33 IDs. The local CLI read-only fallback reports its own version, while native account/plugin discovery uses the selected Gateway.
- The official brief lists 33 surfaces including built-in WebChat. The CLI listed the other 32 plus AgentMail. The sheet projects all 34 identities. Native Gateway `plugins.catalog.browse` also returned exact package metadata and supported additional categories such as voice.
- The original inventory run had no configured chat accounts or MCP servers. Account setup now starts with Gateway `wizard.start` using `flow: "channels"` and the selected provider ID. OpenClaw owns plugin installation, setup questions, credentials and consent. When it returns a WhatsApp account, AgentOS opens that account's native QR flow. A provider may still need an administrator action or a linked device.
- Each channel in the table uses native channel status and an exact account/peer binding if the provider supports routing. Removing employee routing uses the existing native route controls. A shared logout has its own account operation. No live round trips or revocations could be verified without connected, permitted accounts.
- A native OpenClaw managed browser tab opened Example Domain, read its heading and closed the test tab. The official Chrome extension reported a live relay. Shared tabs and an employee’s task-scoped browser authorization are separate. The local Gmail skill reported the `gog` executable missing, and the Secure Browser provider did not report typed dispatch on this Gateway.
- Tests that cover config projection, blocked cross-workspace access and missing-account routing use deterministic fixtures. They do not authenticate to an external application.

## Channels

| App / native ID | Source and version evidence | Setup path | Required inputs or current blocker |
| --- | --- | --- | --- |
| Telegram · `telegram` | OpenClaw `@openclaw/telegram` · 2026.12.2 bundled, disabled | [AgentOS token form and native group routing](https://docs.openclaw.ai/channels/telegram) | Bot token, explicit allowlist and company group |
| WhatsApp · `whatsapp` | OpenClaw `@openclaw/whatsapp` · 2026.12.2 listed | [Native QR once plugin is enabled, then explicit routing](https://docs.openclaw.ai/channels/whatsapp) | Dedicated named account and phone QR approval |
| Discord · `discord` | OpenClaw `@openclaw/discord` · 2026.12.2 listed | [Native installation guide and AgentOS token form](https://docs.openclaw.ai/channels/discord) | Bot token, server membership and Discord intents |
| Slack · `slack` | OpenClaw `@openclaw/slack` · 2026.12.2 listed | [Native installation guide and AgentOS app-token form](https://docs.openclaw.ai/channels/slack) | Bot token, Socket Mode app token and approved channel |
| Signal · `signal` | OpenClaw `@openclaw/signal` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/signal) | Registered signal-cli daemon and dedicated number |
| Google Chat · `googlechat` | OpenClaw `@openclaw/googlechat` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/googlechat) | Google Chat app, service account and webhook reachability |
| Microsoft Teams · `msteams` | OpenClaw `@openclaw/msteams` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/msteams) | Teams app and bot credentials, tenant approval and callback |
| iMessage · `imessage` | OpenClaw `@openclaw/imessage` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/imessage) | Supported macOS host, imsg and system permissions |
| Matrix · `matrix` | OpenClaw `@openclaw/matrix` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/matrix) | Homeserver, Matrix account and allowed rooms |
| Mattermost · `mattermost` | OpenClaw `@openclaw/mattermost` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/mattermost) | Server URL, bot account/token and team routing |
| Nextcloud Talk · `nextcloud-talk` | OpenClaw `@openclaw/nextcloud-talk` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/nextcloud-talk) | Nextcloud server, bot/webhook and room permission |
| IRC · `irc` | OpenClaw `@openclaw/irc` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/irc) | Server, TLS, nickname and explicit channels |
| Synology Chat · `synology-chat` | OpenClaw `@openclaw/synology-chat` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/synology-chat) | Synology Chat bot/webhook and explicit routing |
| SMS (Twilio) · `sms` | OpenClaw `@openclaw/sms` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/sms) | Twilio account, authorized number and verified webhook |
| Twitch · `twitch` | OpenClaw `@openclaw/twitch` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/twitch) | Authorized Twitch bot and channel |
| X / Twitter · `x` | OpenClaw `@openclaw/x` · 2026.12.2 bundled, disabled | [Native host guide](https://docs.openclaw.ai/channels/x) | OAuth, permitted event mode and explicit scope |
| Nostr · `nostr` | OpenClaw `@openclaw/nostr` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/nostr) | Nostr identity and permitted relay/peer setup |
| LINE · `line` | OpenClaw `@openclaw/line` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/line) | Messaging API channel, token/secret and webhook |
| Feishu · `feishu` | OpenClaw `@openclaw/feishu` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/feishu) | Feishu/Lark app credentials, approved scopes and events |
| QQ Bot · `qqbot` | OpenClaw `@openclaw/qqbot` · 2026.7.1 listed | [Native host guide](https://docs.openclaw.ai/channels/qqbot) | QQ application credentials and approved access |
| WeChat · `openclaw-weixin` | Tencent `@tencent-weixin/openclaw-weixin` · 2.4.8 documented | [External package guide](https://docs.openclaw.ai/channels/wechat) | Tencent package review and device QR sign-in. Inspect pairing and revocation support |
| WeCom · `wecom` | External. The exact provider package requires review · Unverified | [External package guide](https://docs.openclaw.ai/channels/wecom) | Review exact external package and approved enterprise bot connection |
| Yuanbao · `yuanbao` | External. The exact provider package requires review · Unverified | [External package guide](https://docs.openclaw.ai/channels/yuanbao) | Review external plugin and provider authorization |
| Zalo · `zalo` | OpenClaw `@openclaw/zalo` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/zalo) | Official Account bot credentials and access policy |
| Zalo Personal · `zalouser` | OpenClaw `@openclaw/zalouser` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/zalouser) | Dedicated approved Zalo account and device linking |
| Zalo ClawBot · `openclaw-zaloclawbot` | Zalo `@zalo-platforms/openclaw-zaloclawbot` · 0.1.4 documented | [External package guide](https://docs.openclaw.ai/channels/zaloclawbot) | Pinned external plugin and Mini App QR approval |
| A2A · `a2a` | OpenClaw `@openclaw/a2a` · 2026.12.2 bundled, disabled | [Native agent communication guide](https://docs.openclaw.ai/channels/a2a) | Explicit peer, identity and agent routing approval |
| Reef · `reef` | OpenClaw `@openclaw/reef` · 2026.12.2 bundled, disabled | [Native agent communication guide](https://docs.openclaw.ai/channels/reef) | Explicit trusted peer pairing and agent access |
| Raft · `raft` | OpenClaw `@openclaw/raft` · 2026.12.2 listed | [Native agent communication guide](https://docs.openclaw.ai/channels/raft) | Raft CLI wake bridge and approved external agent |
| Buzz · `buzz` | OpenClaw `@openclaw/buzz` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/buzz) | Native provider setup and reviewed sender access |
| ClickClack · `clickclack` | OpenClaw `@openclaw/clickclack` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/clickclack) | Native provider setup and authorized agent/account |
| Tlon · `tlon` | OpenClaw `@openclaw/tlon` · 2026.12.2 listed | [Native host guide](https://docs.openclaw.ai/channels/tlon) | Authorized Urbit ship and channel policy |
| WebChat · `webchat` | Built-in Gateway WebChat · 2026.12.2 | [Built-in employee Message action](https://docs.openclaw.ai/web/webchat) | Operator authentication to the built-in Gateway surface |
| AgentMail · `agentmail` | Catalog `@agentmail/agentmail` · 0.2.3 listed | [Discovery and native installation review](https://openclaw.ai/integrations) | Review official-catalog external package and approved mailbox |

## Browser, email and app plugins

| Connector | AgentOS path | Evidence and remaining gate |
| --- | --- | --- |
| Chrome | Native extension inspect/install/verify, existing-session and managed profile status | Official relay connected. Private tab/account access must be approved and verified separately. Existing session attachment follows Chrome consent. The managed profile read the public test page. |
| Custom website | Existing named Secure Browser account and employee access controls | Requires provider verification and task-scoped dispatch. The current Gateway reported unsupported. |
| Gmail, Drive, Calendar, Contacts | Native gog status, signed-in browser where supported, vetted MCP configuration | gog executable missing. OAuth scopes, effective employee tools and actual provider behavior remain unverified. |
| Gmail Pub/Sub and IMAP | Native email automation guides | Inbound triggers only. Requires explicit account, hook and ingress setup. |
| Notion and Linear | Reviewed HTTP MCP presets in the existing manager | Presets start disabled. Linear uses the vendor’s read-only endpoint. No external OAuth or read-only provider probe was available without an authorized account. |
| GitHub, Vercel, Supabase, Neon, Stripe | Official vendor setup and existing MCP manager | Scope and client-registration review required. Supabase needs project-level review. No unrestricted preset or agent grant. |
| Meet, Teams meetings, Zoom, Slack Huddles, FaceTime and Voice Call | Native plugin directory and versioned setup docs where offered | Voice directory reported Google Meet, Teams meetings, Zoom and Voice Call as installable. Audio, host, login and join consent must be checked per plugin. |
| Vault, 1Password and other app-facing plugins | Native installed inventory or on-demand OpenClaw and ClawHub discovery | Vault was present and disabled. Package, version, host requirements and authorization must be checked before enabling third-party code. |
| Legacy account approval | Existing Secure Browser path when supported | Approval-required legacy dispatch is blocked. No authority bypass. |

The channel setup panel keeps an explicitly chosen provider. The owner who starts a setup session can continue or close it. An older Gateway without channel setup can use its Control UI on the Gateway host. A configured account and a verified employee route are separate states. Browser credentials remain in their native stores. The panel displays effective session MCP tools where OpenClaw reports them, and saved server definitions remain separate from employee grants.

Sources for app setup are the [OpenClaw integration directory](https://openclaw.ai/integrations), [OpenClaw plugin inventory](https://docs.openclaw.ai/plugins/plugin-inventory), [Chrome extension guide](https://docs.openclaw.ai/tools/chrome-extension), [OpenClaw MCP guide](https://docs.openclaw.ai/tools/mcp), [Linear](https://linear.app/docs/mcp) and [Notion](https://developers.notion.com/guides/mcp/overview).

Chrome and Gmail marks are bundled from their Google product assets. The Slack mark comes from the [Slack Media Kit](https://slack.com/media-kit). Other bundled marks use the project's Simple Icons dependency.

## Browser verification

The private HTTPS build opened the picker for the PlaceDJ, CoinCollect and GhostChat managers. Chromium exercised search, non-featured Matrix setup, Telegram, native Gmail skill status, a read-only Linear preset review, and official plugin discovery. Screen sizes were 320, 390, 430 and 1440 CSS pixels with both themes represented.

Warm visible response on the private build had a p50/p95 of 30.2/31.8 ms on desktop and 32.0/33.7 ms at 390 px. The first open in a fresh browser context had a p50/p95 of 37.0/40.1 ms and 30.4/31.9 ms respectively. These measurements start on the workspace canvas and stop at the next frame containing the sheet. Native inventory fetch and account authorization are outside those measurements.
