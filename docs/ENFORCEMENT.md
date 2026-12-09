# What Cloak actually enforces

This document exists because the honest answer to "why can I still open that
site?" was not available. The interface said a session was locked, the site
opened anyway, and everything after that was guesswork. A tool that changes your
machine has to be able to say exactly what it changed, what that change can do,
and what it cannot.

So this is the description of the mechanism, not of the intention. Where a layer
is weaker than it sounds, that is written down here rather than left for you to
discover at the moment it matters.

**Nothing here is bypass-proof, and Cloak is not trying to be.** An
administrator on their own machine can stop the service, edit the hosts file, or
open a browser Cloak has no extension in. Design rule R1 says there is always a
way out, and R6 forbids the rootkit and anti-tamper tricks that would be needed
to close these gaps. What Cloak does is raise the cost of a detour from *zero
seconds and no thought* to *a deliberate, conscious act*. For the thing focus
software is actually for — the reflex, the muscle-memory tab — that is the
difference that matters. If you want a guarantee against a determined
adversary who is also the machine's administrator, no user-space tool can give
you one, and any that claims to is lying.

---

## The seven layers

Cloak applies its layers in this order, and rolls them back in the reverse:

| # | Layer | Unit it works on | Applies at |
|---|-------|------------------|-----------|
| 1 | `hosts` | whole domain names | every level |
| 2 | `firewall` | programs | Strict and above |
| 3 | `dns` | resolvers and browser DoH settings | Strict and above |
| 4 | `incognito` | private browsing in Edge, Chrome and Brave | allowlist blocks (Strict and above) |
| 5 | `process` | running applications | Strict and above |
| 6 | `hardening` | Task Manager, the installer/uninstaller, time and account settings | Strict and above |
| 7 | `windowGuard` | single windows, by title or block action | when a profile uses title rules or "minimise" |

Every layer that changes something persistent writes an undo record to
`enforcement.journal` **before** it touches the machine (design rule R3). That
file is how `npm run recover` — and `docs/RECOVERY.md` — put things back
without needing Cloak to be running or even installed.

### 1. The hosts file — fast, machine-wide, domain-only

Cloak owns exactly one delimited block in `C:\Windows\System32\drivers\etc\hosts`,
between `# >>> CLOAK SESSION` and `# <<< CLOAK SESSION`, and nothing else in
that file. Restore cuts the block out and leaves every other byte as found, so a
VPN client that edited the file mid-session does not lose its entries.

**Can:** block a whole domain, by name, for *every* application on the machine at
once — browsers you have never heard of, the Electron app that embeds a browser,
the command line. Failure is instant: the name does not resolve.

**Cannot:** see URLs. It has no idea whether you asked for a documentation page
or a video, so it can never allow part of a site. And there is no wildcard — no
line you can write in a hosts file means "sink everything" — so **the hosts file
cannot express an allowlist at all.** It can only hold a list of names to sink.

That last point is the important one. When your policy says "allow these 5 sites",
Cloak cannot translate that into hosts entries. What it does instead is sink a
seeded list of **40 distraction domains** (social, video, games, news, shopping),
minus anything your allowlist explicitly permits, plus your own deny list and
categories. It is a denylist standing in for an allowlist, and the substitution
is lossy: **a distracting site nobody thought to seed stays reachable.**

**Exceptions are handed to the extension, never punched into the hosts file.**
An allowed page inside a blocked site — `reddit.com/r/study/*` with `reddit.com`
blocked — cannot open while the hosts file sinks `reddit.com`. So at Strict and
Maximum, *while the extension is confirmed running* (heard from within 60 seconds,
no unsupported browser open, incognito covered), a site named by an allow rule is
left out of the hosts block and the extension enforces the rest of it. The moment
the extension goes quiet, the site is sunk again, exception and all. At Light no
heartbeat is required, so nothing proves an extension exists, and the site stays
sunk: the Websites screen says so when an exception will not open.

### 2. The firewall — programs, not destinations

At Strict and above, Cloak sets each Windows profile's outbound default to block
and adds allow rules for the programs the policy permits. Every rule carries
`-Group Cloak`, so `Remove-NetFirewallRule -Group Cloak` removes all of them.

**Can:** stop applications outside your policy from reaching the network at all —
a game, a chat client, a second browser launched to escape the extension. This is
containment, and it is real.

**Cannot: give you a website allowlist.** A Windows firewall rule keyed on a
program says nothing about where that program may connect. A browser Cloak allows
through can reach every site on the internet. Earlier versions of Cloak's source
comments claimed the firewall was "what makes the allowlist true"; it is not, and
that claim has been removed. If you turn on Strict expecting the firewall to
enforce your list of allowed sites, it will not.

There is also a safety floor here, added after this layer nearly left a machine
with no internet: if switching to deny-by-default would leave **zero** allow
rules for any program other than Cloak's own, Cloak declines to throw the switch
and reports itself unhealthy instead. A focus tool that takes your network down
has failed at being a focus tool.

### 3. DNS — closing the routes around the hosts file

Pins each adapter's resolver to `1.1.1.1` for the session, and turns
DNS-over-HTTPS off through the documented enterprise policy keys for **Chrome,
Edge, Firefox and Brave**. Both are recorded exactly as found — including
"this registry value did not exist" — so uninstalling Cloak does not leave a
policy key behind that quietly disables a feature you chose.

**Can:** stop a browser resolving names over HTTPS and skipping the hosts file
entirely, which several browsers do by default.

**Cannot:** block anything by itself. This layer only makes layer 1 hold.

### 4. Private browsing — off during allowlist blocks

During an allowlist block, Cloak sets each vendor's documented policy value
(`InPrivateModeAvailability = 1` for Edge, `IncognitoModeAvailability = 1` for
Chrome and Brave) so private windows can't be opened. The values found before
are journalled first and put back when the block ends, on a break that drops the
allowlist, or by `cloak-recover`.

**Why:** an allowlist block depends on the extension seeing every window, and
the extension only runs in a private window if you allowed it there. Without
this layer, Cloak's only option was to keep closing the browser.

**Cannot:** reach Firefox, whose private windows the extension doesn't cover
either; Firefox is treated as an unsupported browser during allowlist blocks.

### 5. Processes — closing what is running

Polls for running applications the policy does not allow and asks them to close
before forcing it, so an editor can prompt about unsaved work. Never touches a
protected system process; that check runs immediately before the terminate call,
not when the policy is compiled.

**Can:** close a distracting application that is already open.

**Cannot:** know about applications you never told it about. Cloak does not
enumerate everything installed on your machine. It acts on the names in your
policy and on nothing else, so an app you did not list is an app that keeps
running.

### 6. Hard lockdown — Task Manager, the installer, time and account settings

**Status: five blocks, each a documented, reversible Windows mechanism, each
switched on at Strict and above.** Unlike the layers above, this one is not
about your policy's websites or applications — it closes the specific tools
someone could otherwise use to undo a session from underneath it.

| Block | Mechanism |
|---|---|
| Task Manager | `DisableTaskMgr` under the interactive user's registry hive |
| The installer | Its filename is on the kill list |
| The uninstaller | Refuses to run while a session is locked; its filename is also on the kill list, belt and braces |
| Time and date | `SeSystemtimePrivilege` removed via `secedit`; the classic dialog and the modern Settings page both closed |
| Account settings | The classic dialog closed; the modern Settings pages disabled at the source |

**Can:** turn a five-second undo (open Task Manager, end the service) into a
tool that reasserts itself. **Cannot: survive an administrator who is willing to
edit the registry back by hand** — the Task Manager block is deliberately
*"enforceable friction, not an absolute barrier"*: `regedit.exe` stays available
(design rule R6 does not let Cloak block it), and the value is reasserted on the
next health check rather than made unbreakable. **Cannot** remove
`SeSystemtimePrivilege` from an account that holds it through the
Administrators group rather than directly — which is most single-user admin
installs — because Windows grants that privilege to the group, not the account,
and there is no supported mechanism to override a group grant for one member.

### 7. Window guard — one window, not the whole program

Minimises a blocked app's window when a profile's block action is "minimise",
and closes a single window whose title matches a title rule with a polite
`WM_CLOSE`. It never touches a protected process and spawns nothing when a
session has neither.

### The browser extension — the only URL-level layer

**Status: distributed, with one trusted extension ID.** The installer writes the
managed-storage bridge policy for Chrome and Edge; you load the extension
yourself (it is not force-installed). It filters only while a block is running.

This is the layer that can see a full URL, and therefore the only one that can
do real allow-listing, per-page rules, or "this channel but not that one". It
covers the browsers it is installed in and nothing else. It checks in with the
service every 30 seconds; if the service hears nothing for 2 minutes during an
allowlist block, it closes the browser (the hosts file keeps sinking what it
can either way).

---

## So what does a policy actually do, today?

| Policy setting | What really happens |
|---|---|
| Website **deny** list, categories | Sunk in the hosts file. Works machine-wide. Reliable. |
| Website **allow** list at Light | Nothing — Light is a denylist by design. |
| Website **allow** list at Strict/Maximum | **Approximated.** 40 seeded distraction domains are sunk, minus your allowed ones. Sites outside that list stay reachable until the extension covers this. |
| Pages, searches, exceptions (URL rules) | Enforced by the extension only. Exceptions inside a blocked site work at Strict/Maximum while the extension runs; at Light the hosts file wins. |
| YouTube Fortress | Enforced by the extension. With no extension installed, the service blocks `youtube.com` outright instead — never leaves it unfiltered. |
| Application allow list | Unlisted apps are closed when running (Strict+), and denied network access by the firewall (Strict+). |
| VPN resistance (Maximum) | Known VPN executables and ports blocked. A VPN client not on the list is not blocked. |
| Pause / policy edits | Refused at Strict and above. Enforced in the service, not the interface (R8). |

## Check it yourself, don't take this document's word for it

```
npm run doctor
npm run doctor -- --data-dir "C:\ProgramData\Cloak"
```

It reads the machine and reports facts: which data directory is in use and what
is in it, whether a session has ever been committed, what the running service
says its state is, what is actually in the hosts file right now, and how many
firewall rules are in the Cloak group. Where it cannot tell, it says so rather
than filling the gap in. Run it from an administrator terminal to include the
firewall.

## What is deliberately not done

- **No rootkit, no driver, no anti-virus evasion** (R6). These would make the
  layers harder to remove and would make Cloak indistinguishable from malware.
- **No blocking that cannot be undone without Cloak** (R2). Every change is
  journalled and removable by hand; `docs/RECOVERY.md` is the manual procedure.
- **No enforcement in the interface** (R8). Closing the window changes nothing —
  the session lives in the service.
- **Never blocking the way out** (R1, R9). The 48-hour master reset is available
  at every lockdown level and in every state, including `failed`; loopback is
  never sunk, and Cloak's own processes are never firewalled off. No enforcement
  layer may delay it or make it conditional — a layer that could is a defect, not
  a tuning question.
