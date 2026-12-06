# Phase 11b — the checks that need a real Windows desktop and a real browser

Exit tests **6 and 7** cannot be automated: proving a browser actually gets closed,
and that a real extension's managed policy actually reaches it, needs a real browser
window and a real, logged-in desktop — the same reason phase 9's Check H1 and phase
8's Check W1 are manual too.

> 6. **Windows:** extension force-installed by policy; disabling it sinks the denylist
>    within the grace period and closes the browser only on the second stage; incognito
>    is covered
> 7. **Windows:** `check-enforcement.mjs` — the policy now changes which hosts are sunk,
>    so R2 must still hold

**Exit test 6's own wording assumes force-install.** S1 (`PARITY_PLAN.md` §5) found that
off-store force-install needs the machine domain-joined, Azure-AD-joined, or enrolled in
Chrome Enterprise Core — none of which apply to this machine — and the owner's decision
on 20 Sep 2026 was to build phase 11 for the **user-loaded, user-removable** extension
instead, with this phase's escalation ladder as the *primary* defence rather than a
backstop for a force-install that was never going to happen here. So Check E1 below tests
everything exit test 6 actually cares about — disabling the extension, the grace period,
the second-stage close, incognito — against that architecture instead.

## Before you start

- You will need **an elevated PowerShell** for the registry step (managed policy lives
  under `HKLM`) and **Edge or Chrome** with the unpacked extension already built.
- This uses your **real Chrome or Edge profile** — it is the only way to test a real
  browser actually closing. Close anything you would mind losing: an open tab is not
  saved by Cloak, the same way closing any window is not.
- Cloak's own data is untouched by this check the same way it is in Check H1 — it runs
  a throwaway daemon, not your installed one.

## Check E1 — the escalation ladder, for real

### Step 1 — build the extension

```
cd C:\Users\ASUS\Downloads\Cloak_v1
npm run build
npm run build:extension
```

### Step 2 — load it, unpacked

- Open `edge://extensions` (or `chrome://extensions`)
- Turn on **Developer mode** (top right)
- **Load unpacked** → select `packages\extension\dist-ext`
- Confirm the extension's id shown on its card is exactly
  `oofiohagocannoldohlnjehecoekebkm` — the manifest's `key` field pins this, and
  `CLOAK_EXTENSION_IDS` in `blocklist.ts` only accepts this one. A different id here
  means the pinned key and what Chrome actually derived have drifted apart, and
  nothing past this point will authenticate — stop and report that first.
- Click **Details** → turn on **Allow in Incognito** (this is what exit test 6's
  incognito half is checking — leave it off for the run in Step 6 below)

### Step 3 — give it the bridge token, without force-install

**Confirmed working, 21 Sep 2026:** `chrome.storage.managed` reaches a
**developer-mode-loaded** extension the same way it reaches a force-installed one —
Chrome's documentation said a `3rdparty\extensions\<id>` policy applies to any installed
copy of that id regardless of how it was installed, and this is the one place that claim
was actually tested against this specific extension rather than assumed. The steps below
are unchanged; they are no longer a test of whether the mechanism works, only of whether
you have typed it correctly.

Pick **one real token** (any string; Step 4's script is told to use the same one by
default) and write it to the registry, elevated:

```
reg add "HKLM\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy" /v bridgeToken /t REG_SZ /d "e1-test-token-change-me" /f
reg add "HKLM\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy" /v bridgeUrl /t REG_SZ /d "http://127.0.0.1:47199/policy" /f
```

(Use the `Google\Chrome` path instead of `Microsoft\Edge` if you loaded it into Chrome.)

Restart the browser completely (not just the tab) so it re-reads managed policy, then
reopen `edge://extensions`, click the extension's **service worker** link under
"Inspect views" to open its console, and run:

```js
chrome.storage.managed.get(null, console.log)
```

Confirm it prints `{bridgeToken: "e1-test-token-change-me", bridgeUrl: "http://127.0.0.1:47199/policy"}`
(or your own values, if you changed them) before continuing to Step 4. If you changed
either value, pass the same ones to the script in Step 4 via `CLOAK_BRIDGE_TOKEN` and
`CLOAK_BRIDGE_PORT` — see that step.

### Step 4 — start a throwaway daemon that talks to it

In the elevated PowerShell:

```
cd C:\Users\ASUS\Downloads\Cloak_v1
node scripts/check-escalation-ladder.mjs
```

(If you used different values in Step 3: `$env:CLOAK_BRIDGE_TOKEN = "..."` and
`$env:CLOAK_BRIDGE_PORT = "..."` before running it.)

This starts a real daemon against a throwaway data directory, with real Windows
enforcement (your real hosts file; Strict lockdown's hard blocks, restored the same way
Check H1's are), a real `BrowserGuard` wired to a real `CommandRunner`, and a Strict
session with `websites.urlRules` denying `example.com` — a plain host, so
`hostOnlySinkableDenyHosts` can fold it into stage 1 and you have something concrete to
watch fail. It prints the bridge port and token it is using (confirm they match what you
put in the registry), then locks the session and prints the numbered walkthrough for
Step 5 below. Every escalation the ladder takes is logged live as it happens.

### Step 5 — watch the ladder

With the session running and the extension's bridge token confirmed working:

1. **Disable the extension** (`edge://extensions` → toggle it off). This is the
   heartbeat going quiet, not an unsupported browser — `websiteFilterStatus`'s
   `'unheard'` path.
2. Within the next health tick (the script's own output says the interval), watch for
   a log line like `the website filter is absent (unheard) — sinking what the hosts
   layer can`. Confirm a site from your policy's `urlRules` (if the test policy has
   one) is now unreachable — that is stage 1, hosts-only, browser untouched.
3. Keep the browser open. Within a further tick or two, expect a log line like
   `closed msedge.exe (pid ...) — unheard` and the browser window itself closing.
   That is stage 2.
4. Re-open the browser and disable the extension again (up to twice more). Confirm the
   cooldown: a close within 60 seconds of the last one does not happen again until it
   has passed. After the third close this session, expect `the browser-kill budget is
   spent for this session` and no further closes, however long you leave it disabled —
   stage 3, degraded.

### Step 6 — incognito

With **Allow in Incognito switched off** (undo Step 2's toggle), start a fresh session
and open an incognito window. Expect the same `'incognito-not-covered'` escalation as
Step 5, on the same timeline — incognito being uncovered is treated exactly like the
heartbeat going quiet, because from the extension's own perspective in a spanning
incognito window it has no visibility into, it might as well have.

### Failures to report

- **Step 3's console print is empty or errors.** Stop here and report it — see above.
- **The extension's id is not `oofiohagocannoldohlnjehecoekebkm`.** The pinned key and
  what Chrome derived have drifted; report the id shown.
- **Stage 1 never sinks anything.** Either `blockWebsitesOutright` never became true —
  check the daemon's own log for a re-plan line — or the policy under test had nothing
  in `urlRules` that reduces to a sinkable host (see `hostOnlySinkableDenyHosts`'s doc).
- **The browser is closed before the grace period, or without a prior "asked" log.**
  `BrowserGuard`'s two-step ask-then-force is supposed to give a window a chance to
  close itself first.
- **A fourth close happens after the budget is spent.** The rate limit itself is broken
  — report the exact sequence of timestamps from the log.

## Check E2 — `check-enforcement.mjs`, re-run

Exit test 7 is a re-run, not a new check — the same real-machine round trip phase 4
built, re-run because this phase changed *which* hosts a session can sink mid-session
(the `hostOnlySinkableDenyHosts` fallback), which is new ground `check-enforcement.mjs`
has not covered before.

```
node scripts/check-enforcement.mjs
```

(Elevated PowerShell — it edits the hosts file for real, then restores it and confirms
byte-identity, same as every prior phase's run of this same script. Not wrapped in an
npm script; it never has been — see `verify-phase.mjs`'s own phase 10 notes.)

Expected: the same clean pass phase 10's run of this ended with — R2 holds.
