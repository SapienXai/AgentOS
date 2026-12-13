# AgentOS 0.12.0

## Highlights

- Recover interrupted tasks, review deliveries, request revisions and share notes from Mission Control.
- Discover OpenClaw installations during setup and follow update progress through verification.
- Use the same release number for the CLI, desktop builds, OpenClaw plugin and operator skill.

## OpenClaw compatibility impact

Target OpenClaw 2026.12.7. Check the installed runtime before upgrading the bridge. Other OpenClaw versions have not been certified for this release.

## Security impact

OpenClaw continues to own credentials and Gateway authorization. Review remote access and worker permissions after upgrading.

## Upgrade notes

Back up local state and use the installer for your platform. Run `agentos doctor --deep --json` after installation. Desktop preview packages are updated manually. Check the download page for platform availability.
