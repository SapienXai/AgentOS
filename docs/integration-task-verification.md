# Integration task verification

Run these checks in a disposable checkout with an isolated home and OpenClaw state. Use the pinned OpenClaw package from the workspace. Keep proof files outside the repository. Never use production credentials or a real bot.

## Channels and plugins

```sh
node -r ./tests/register-paths.cjs -r jiti/register.js scripts/channel-delivery-certification.ts
```

The native Telegram plugin polls a loopback Bot API fixture. Two senders exercise the allowlist. Expect one model fixture completion, one response with the matching nonce, one support session for the allowed peer and an enabled plugin in native inventory. The check covers the observed test interval. It cannot guarantee delivery through Telegram or exactly-once behavior after a crash.

## Accounts and browser profiles

Install Playwright Chromium in the test environment, then run

```sh
NODE_ENV=test AGENTOS_BROWSER_TASK_PROOF=1 npm test -- tests/secure-browser-accounts.test.ts
```

The denied agent must fail before a profile write. The allowed binding supplies the private CDP endpoint for a real Chromium read of a local fixture. The provider, authentication marker and config adapter are test doubles. The check also verifies binding cleanup. A real worker and an approved test account are still needed to certify a specific website.

## MCP

After a production build, set WORKFORCE_OPENCLAW_PACKAGE and WORKFORCE_MCP_SDK to the absolute package roots, and WORKFORCE_EVIDENCE to an isolated output directory. Run

```sh
node -r ./tests/register-paths.cjs -r jiti/register.js scripts/workforce-experience-preview.cjs --native-mcp
```

Inspect native-mcp.json for correlated callbacks across stdio and HTTP, restart and disabled access. A listed tool only establishes visibility. A successful fixture call proves that operation for the tested session and transport. Never apply that result to other agents or live services.
