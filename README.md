# Cloak

Local-first digital lockdown for Windows. Cloak locks the computer into a chosen work policy for a set duration: website block/allow lists, application blocking, lockdown levels (Light blocks websites; Strict also blocks apps), breaks, and a password-protected stop with an emergency unlock for a forgotten password. No paid APIs.

## Stack

Electron + React + TypeScript, npm workspaces. Enforcement runs with admin rights (hosts file, Windows Firewall, process control).

| Package | Role |
| --- | --- |
| `packages/core` | Enforcement service and recovery tool |
| `packages/ui` | Electron + React desktop app |
| `packages/shared` | Types and logic shared across packages |
| `packages/extension` | Browser extension that blocks sites during a session |
| `packages/watchdog` | Keeps the core service alive during a session |

## Develop

Requires Node.js 20.11 or later on Windows.

```
npm install
npm run build
npm test
```

`tests/` holds the per-phase verification suites; `vm-test/` holds the VM check script. Build outputs (`dist/`, `dist-sea/`, `release/`) are not committed.
