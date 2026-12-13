# AgentOS 0.12.0 candidate verification

**Publication blocked, 2026-12-13.** Candidate `e5222f039e066a6b8b98100537b4c79077eedf87` was built by [Release AgentOS](https://github.com/SapienXai/AgentOS/actions/runs/49086121707). [Verification only](https://github.com/SapienXai/AgentOS/actions/runs/49087795925) checked all four CLI archives, launched the Windows and Debian installations, and skipped publication. The [plugin matrix](https://github.com/SapienXai/AgentOS/actions/runs/49086878233) and [skill dry run](https://github.com/SapienXai/AgentOS/actions/runs/49086174102) passed. No public 0.12.0 release was created by these checks.

- Windows x64 installer SHA-256 from the install proof is `5a694df9a15c9894b191f3dc1296c04c4b0a82f0521714e3c6c47f5051ea87f4`.
- Debian x64 installer SHA-256 from the install proof is `03316cedc20ff76d951754665c9d73f4512aa088b8aee8fcc4bd4e2a72687ea4`.
- The macOS ARM64 DMG contained version 0.12.0. The bundled server passed a loopback smoke test on macOS. The application signature is ad hoc. Developer ID, notarization, Windows Authenticode and stable automatic updates remain unverified.
- The project production dependency audit passed. The isolated OpenClaw audit on macOS ARM64 and Linux x64 reported five high findings for 2026.12.7 and three for 2026.12.10. See [audit evidence](agentos-0.12.0-local-checks.json).
- The production gate rejected OpenClaw 2026.12.7. The affected packages were npm, openclaw, tar, undici and ws. Image security, rollback, artifact approval and Railway acceptance are blocked. No live deployment or rollback was performed.

Use a verified upstream build with a passing audit. Rebuild and recertify any changed runtime, verify the image and rollback, and collect fresh proof for the exact candidate. Keep the release blocked until its production gate passes. Never transfer approval or archive digests to another build.
