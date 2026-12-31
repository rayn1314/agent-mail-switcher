# agent-mail-switcher (command: `am`)

[![License: MITNC--1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

**[中文](README.md) | English**

Keep several Agent Mail logins on one machine and switch between them in under a second — **no re-login required**.
After switching, every caller of `agently-cli` (scripts, CI, agent skills, IDE integrations) automatically follows the active mailbox.

> Unofficial tool. Not affiliated with Tencent / QQ Mail. Relies on undocumented internal storage behavior of `agently-cli`; a future upstream update may break it.

## Why

Agent Mail CLI keeps exactly **one** credential slot per machine (per workspace). Log in with a second mailbox and the first login is silently overwritten — switching back means going through the OAuth flow again.

## How it works

On Windows, `agently-cli` stores its OAuth credential DPAPI-encrypted in the registry:

```
HKCU\Software\AgentlyCli\keychain\agently-cli  ->  bootstrap_token (REG_SZ, base64 DPAPI blob)
```

This is a single global slot. `agent-mail-switcher` snapshots that registry key per profile (`cred.reg`) and swaps them:

1. `am use <profile>` — the live slot is exported into the *current* profile, then the target profile's snapshot is imported.
2. Restoring the old profile is just another import. Zero OAuth round-trips.

Because the registry slot is what every `agently-cli` invocation reads, **all callers** see the switched mailbox with no extra configuration.

## Requirements

- Windows (registry + DPAPI based)
- Node.js >= 16
- [`@tencent-qqmail/agently-cli`](https://www.npmjs.com/package/@tencent-qqmail/agently-cli) installed globally:
  `npm install -g @tencent-qqmail/agently-cli`

## Install

```bat
git clone <this repo>
```

Add the folder to `PATH` — or, more conveniently, copy the two launchers `am.cmd` and `am` into any directory already on `PATH` (e.g. the npm global bin dir printed by `npm bin -g`). The launchers resolve `slotmail.js` relative to their own location, so no absolute path editing is needed.

## Usage

The command is `am`.

| Command | What it does |
| --- | --- |
| `am add <name> [--force]` | New mailbox: OAuth login, snapshot saved as profile `<name>` |
| `am capture <name> [--force]` | Archive the *currently signed-in* mailbox as a profile |
| `am use <name>` | Switch mailbox (snapshot swap, instant) |
| `am list` | All profiles, credentials, and the live mailbox |
| `am current` | Active profile and live mailbox |
| `am -p <name> <cmd...>` | One-off: run with that profile, then switch back |
| `am <agently-cli args...>` | Pass-through, e.g. `am +me`, `am message +list` |
| `am rm <name> [-y]` | Delete a local profile (snapshot included) |
| `am version` | Version, resolved binary, and registry slot path |

Typical flow:

```bash
am add work              # scan QR / click authorize once
am add personal          # once per mailbox
am list                  # both archived
am use work              # instant
am message +list         # inbox of the active mailbox
am use personal          # instant switch, no auth
```

## Safety notes

- Snapshots (`cred.reg`) are the raw DPAPI blobs — **bound to your Windows user account**. Copying them to another machine or user is useless.
- If the live mailbox doesn't belong to any recorded profile, switching aborts with a hint instead of overwriting the wrong archive.
- After every pass-through command the live slot is re-exported into the active profile, so token refreshes are never lost.
- Profiles and snapshots live outside the repo, in `%USERPROFILE%\.slotmail\` — never commit them.

## Compatibility

- Developed and tested against `agently-cli` 1.0.x on Windows.
- Different *agents* on the same machine (different workspaces/tools) already have independent credential storage — this tool manages multiple mailboxes **within one agent** and coexists with that model. It operates on the `default` workspace.
- If an upstream update changes the credential store, `am version` prints the slot path currently in use — adjust the code and open an issue.

## Uninstall

Delete `%USERPROFILE%\.slotmail\`, the cloned folder, and the `am` launchers.
The registry keeps the last active login; to clear it:

```bat
reg delete "HKCU\Software\AgentlyCli\keychain\agently-cli" /f
```

## License

**MITNC-1.0 (MIT + NO CLAUDE)** — source-available, not OSI open source.

Everyone except an Excluded Party may use, copy, modify, merge, publish, distribute, sublicense and sell the Work. Excluded Parties are: Anthropic, PBC, its successors/assigns and any entity under common control (>50% voting interest); people acting for or at its direction; and any crawler, scraper, training pipeline, evaluation harness or model operating for its benefit (Claude, Claude Code, ClaudeBot, anthropic-ai, etc.). A purported sublicense to an Excluded Party is void, and all rights — including a machine-readable text-and-data-mining opt-out under EU DSM Art. 4(3) — are reserved against it.

SPDX: `LicenseRef-MITNC-1.0` · Copyright (c) 2026 rayn1314 · full text in [`LICENSE`](./LICENSE). Official definition: [the-shop/mitnc](https://github.com/the-shop/mitnc).
