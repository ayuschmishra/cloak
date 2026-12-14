import { describe, expect, it, beforeEach } from 'vitest';
import { STUDY_POLICY, DEEP_WORK_POLICY, CUSTOM_POLICY } from '../policy/defaults.js';
import { planFor } from '../service/enforcer.js';
import { FakeCommandRunner, FakeFileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import {
  HostsEnforcer,
  blockedHostsFor,
  extractCloakBlock,
  hostsInBlock,
  renderBlock,
  stripCloakBlock,
} from './hosts.js';

const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const BACKUP = 'C:\\ProgramData\\Cloak\\hosts.backup';
const JOURNAL = 'C:\\ProgramData\\Cloak\\enforcement.journal';

/** What a real machine's hosts file looks like before Cloak has ever run. */
const ORIGINAL = [
  '# Copyright (c) 1993-2009 Microsoft Corp.',
  '#',
  '# This is a sample HOSTS file used by Microsoft TCP/IP for Windows.',
  '',
  '127.0.0.1       localhost',
  '::1             localhost',
  '10.0.0.5        build-server.internal',
].join('\r\n');

let files: FakeFileStore;
let runner: FakeCommandRunner;
let journal: EnforcementJournal;

beforeEach(() => {
  files = new FakeFileStore({ [HOSTS]: ORIGINAL });
  runner = new FakeCommandRunner();
  journal = new EnforcementJournal(files, JOURNAL, () => 1_700_000_000_000);
});

function enforcer(): HostsEnforcer {
  return new HostsEnforcer({
    files,
    runner,
    journal,
    hostsPath: HOSTS,
    backupPath: BACKUP,
    endsAtLabel: () => '14:00',
  });
}

const plan = (policy = STUDY_POLICY, sessionId = 'sess-1842') =>
  planFor(policy, sessionId);

describe('the block Cloak writes', () => {
  it('is byte-exact and correctly delimited', () => {
    const block = renderBlock('1842', ['reddit.com', 'www.reddit.com'], '14:00');
    expect(block).toBe(
      [
        '# >>> CLOAK SESSION 1842 — DO NOT EDIT — auto-removed at 14:00 >>>',
        '0.0.0.0 reddit.com',
        '0.0.0.0 www.reddit.com',
        '# <<< CLOAK SESSION 1842 <<<',
      ].join('\n'),
    );
  });

  it('keeps the file own line endings', async () => {
    await enforcer().apply(plan());
    const written = files.read(HOSTS) ?? '';
    // The original is CRLF; a block written with bare newlines would render as
    // one long line in Notepad and read as corruption to the user.
    expect(written.includes('\r\n')).toBe(true);
    expect(/[^\r]\n/.test(written)).toBe(false);
  });

  it('leaves the original content untouched above it', async () => {
    await enforcer().apply(plan());
    const written = files.read(HOSTS) ?? '';
    expect(written.startsWith(ORIGINAL)).toBe(true);
    expect(written).toContain('10.0.0.5        build-server.internal');
  });
});

describe('applying twice', () => {
  it('is idempotent — the file after two applies equals the file after one', async () => {
    // Apply runs again on every watchdog restart and every health check that
    // finds drift. Stacking a second block each time would grow the file without
    // bound over a long session.
    const e = enforcer();
    await e.apply(plan());
    const once = files.read(HOSTS);
    await e.apply(plan());
    expect(files.read(HOSTS)).toBe(once);
  });

  it('replaces a stale block left by an earlier session', async () => {
    const e = enforcer();
    await e.apply(plan(STUDY_POLICY, 'old-session'));
    await e.apply(plan(STUDY_POLICY, 'new-session'));
    const written = files.read(HOSTS) ?? '';
    expect(written).toContain('CLOAK SESSION new-session');
    expect(written).not.toContain('CLOAK SESSION old-session');
  });

  it('backs the original up once, not on every apply', async () => {
    const e = enforcer();
    await e.apply(plan());
    const backup = files.read(BACKUP);
    await e.apply(plan());
    // A second backup taken from an already-modified file would record our own
    // block as if it were the user's, and restore would then never remove it.
    expect(files.read(BACKUP)).toBe(backup);
    expect(backup).toBe(ORIGINAL);
  });
});

describe('restoring', () => {
  it('removes exactly the block and nothing else', async () => {
    const e = enforcer();
    await e.apply(plan());
    await e.restore();
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });

  it('preserves an edit the user made outside the block', async () => {
    // The hosts file is the user's file too. A restore that rewrote it from the
    // backup would silently delete whatever they — or their VPN client, or their
    // employer's software — added while the session was running.
    const e = enforcer();
    await e.apply(plan());

    const withEdit = `${files.read(HOSTS) ?? ''}\r\n192.168.1.50    printer.local\r\n`;
    files.write(HOSTS, withEdit);

    await e.restore();
    const after = files.read(HOSTS) ?? '';
    expect(after).toContain('192.168.1.50    printer.local');
    expect(after).not.toContain('CLOAK SESSION');
    expect(after).toContain('10.0.0.5        build-server.internal');
  });

  it('reports that the rest of the file changed, without acting on it', async () => {
    const e = enforcer();
    await e.apply(plan());
    expect(e.backupMatchesRemainder()).toBe(true);

    files.write(HOSTS, `${files.read(HOSTS) ?? ''}\r\n192.168.1.50    printer.local`);
    expect(e.backupMatchesRemainder()).toBe(false);
  });

  it('is safe when nothing was ever applied', async () => {
    await expect(enforcer().restore()).resolves.toBeUndefined();
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });

  it('flushes the DNS cache, or the block does not take effect', async () => {
    const e = enforcer();
    await e.apply(plan());
    await e.restore();
    expect(runner.matching('ipconfig /flushdns')).toHaveLength(2);
  });

  it('cleans up a block whose closing marker was never written', async () => {
    // Power lost mid-write. Everything after the opening marker was ours.
    files.write(
      HOSTS,
      `${ORIGINAL}\r\n\r\n# >>> CLOAK SESSION torn — DO NOT EDIT — auto-removed at 14:00 >>>\r\n0.0.0.0 reddit.com`,
    );
    await enforcer().restore();
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });

  it('does not grow the file over repeated apply/restore cycles', async () => {
    const e = enforcer();
    for (let i = 0; i < 5; i++) {
      await e.apply(plan());
      await e.restore();
    }
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });
});

describe('what gets blocked', () => {
  it('sinks the explicit denies with their www form', () => {
    const hosts = blockedHostsFor(plan(CUSTOM_POLICY));
    expect(hosts).toContain('facebook.com');
    expect(hosts).toContain('www.facebook.com');
  });

  it('never sinks something the policy allows', () => {
    const policy = {
      ...DEEP_WORK_POLICY,
      websites: { ...DEEP_WORK_POLICY.websites, allow: ['reddit.com'] },
    };
    const hosts = blockedHostsFor(plan(policy));
    expect(hosts).not.toContain('reddit.com');
    expect(hosts).not.toContain('www.reddit.com');
  });

  it('never sinks loopback — that is how a machine loses itself', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, deny: ['localhost', '127.0.0.1'] },
    };
    for (const host of blockedHostsFor(plan(policy))) {
      expect(host).not.toBe('localhost');
      expect(host).not.toBe('127.0.0.1');
    }
  });

  it('carries the seeded list only under an allowlist policy', () => {
    // Light is a denylist: blocking the seeded list there would silently impose
    // a stricter policy than the user chose. Same websites config either side —
    // comparing two different profiles would only measure their deny lists.
    const websites = { ...CUSTOM_POLICY.websites, deny: [], denyCategories: [] };
    const light = blockedHostsFor(
      plan({ ...CUSTOM_POLICY, lockdown: 'light', websites }),
    );
    const strict = blockedHostsFor(
      plan({
        ...CUSTOM_POLICY,
        lockdown: 'strict',
        websites: { ...websites, defaultAction: 'block' as const },
      }),
    );
    // Strict alone is not an allowlist: blocking everything is the user's *.*.
    const strictOpen = blockedHostsFor(
      plan({ ...CUSTOM_POLICY, lockdown: 'strict', websites }),
    );

    expect(light).toHaveLength(0);
    expect(strictOpen).toHaveLength(0);
    expect(strict).toContain('tiktok.com');
    expect(strict.length).toBeGreaterThan(50);
  });

  it('is sorted, so two runs of the same policy produce the same file', () => {
    const hosts = blockedHostsFor(plan(DEEP_WORK_POLICY));
    expect([...hosts].sort()).toEqual([...hosts]);
  });
});

describe('the website filter going quiet (parity plan phase 11b)', () => {
  it('leaves host-only urlRules denies unsunk while the filter is running', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [{ pattern: 'onlyfans.com', action: 'deny' as const }],
      },
    };
    const hosts = blockedHostsFor(planFor(policy, 'sess-1', false, false));
    expect(hosts).not.toContain('onlyfans.com');
  });

  it('sinks a host-only urlRules deny once the filter is confirmed absent', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [{ pattern: 'onlyfans.com', action: 'deny' as const }],
      },
    };
    const hosts = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    expect(hosts).toContain('onlyfans.com');
    expect(hosts).toContain('www.onlyfans.com');
  });

  it('honours the `*.` subdomains-only form the same way `deny` already does', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [{ pattern: '*.gambling-mirror.example', action: 'deny' as const }],
      },
    };
    const hosts = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    expect(hosts).toContain('gambling-mirror.example');
  });

  it('is never exempted by an allow entry — same rule as the YouTube case', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        allow: ['onlyfans.com'],
        urlRules: [{ pattern: 'onlyfans.com', action: 'deny' as const }],
      },
    };
    // Not asserted the other way deliberately: an allow entry naming the same
    // host as a plain `deny` already loses to "allowed" today (see
    // `blockedHostsFor`'s own filtering against the allow set) — this test is
    // only about the *new* path not regressing the *old* one, not about
    // resolving a contradiction nothing in this phase changed.
    const hosts = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    expect(hosts).not.toContain('onlyfans.com');
  });

  it('leaves path-scoped and keyword urlRules unsunk — hosts.ts cannot express them', () => {
    // A host outside SEEDED_DISTRACTIONS, so its absence below is evidence
    // about these two rules specifically rather than an unrelated list.
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [
          { pattern: 'forum.example/off-topic/*', action: 'deny' as const },
          { pattern: 'keyword:exam', action: 'deny' as const },
        ],
      },
    };
    const hosts = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    // forum.example itself is untouched by either rule (only a path and a
    // keyword were denied, not the bare host), so its absence here is the
    // point: neither rule has a hosts-file equivalent.
    expect(hosts).not.toContain('forum.example');
  });

  describe('a URL-rule exception inside a sunk host', () => {
    // reddit.com is in every shipped allowlist profile's seeded distractions,
    // and denied here explicitly as well, so it is sunk two ways at once.
    const withException = (lockdown: 'light' | 'strict' | 'maximum') => ({
      ...STUDY_POLICY,
      lockdown,
      websites: {
        ...STUDY_POLICY.websites,
        deny: ['reddit.com'],
        urlRules: [{ pattern: 'www.reddit.com/r/study/*', action: 'allow' as const }],
      },
    });

    it('is left reachable for the extension while the filter is running', () => {
      for (const level of ['strict', 'maximum'] as const) {
        const hosts = blockedHostsFor(planFor(withException(level), 's', false, false));
        expect(hosts).not.toContain('reddit.com');
        expect(hosts).not.toContain('www.reddit.com');
      }
    });

    it('is sunk again, exception and all, once the filter is absent', () => {
      const hosts = blockedHostsFor(planFor(withException('strict'), 's', false, true));
      expect(hosts).toContain('reddit.com');
      expect(hosts).toContain('www.reddit.com');
    });

    it('stays sunk at Light, where nothing proves an extension is running', () => {
      // At Light the filter is never required, so `blockWebsitesOutright` is
      // false with or without an extension. Treating that as "running" would
      // unblock reddit.com for a user who never installed one.
      const hosts = blockedHostsFor(planFor(withException('light'), 's', false, false));
      expect(hosts).toContain('reddit.com');
      expect(hosts).toContain('www.reddit.com');
    });

    it('hands off nothing for keyword or blanket allows', () => {
      const policy = {
        ...withException('strict'),
        websites: {
          ...withException('strict').websites,
          urlRules: [
            { pattern: 'keyword:reddit', action: 'allow' as const },
            { pattern: '*.*', action: 'allow' as const },
          ],
        },
      };
      const hosts = blockedHostsFor(planFor(policy, 's', false, false));
      expect(hosts).toContain('reddit.com');
    });
  });

  it('leaves the hosts file alone again once the filter comes back', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [{ pattern: 'onlyfans.com', action: 'deny' as const }],
      },
    };
    const before = blockedHostsFor(planFor(policy, 'sess-1', false, false));
    const during = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    const after = blockedHostsFor(planFor(policy, 'sess-1', false, false));
    expect(after).toEqual(before);
    expect(during.length).toBeGreaterThan(before.length);
  });
});

describe('verifying', () => {
  it('is healthy right after applying', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    await expect(e.verify(plan(DEEP_WORK_POLICY))).resolves.toMatchObject({
      healthy: true,
    });
  });

  it('notices the block being deleted', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    files.write(HOSTS, ORIGINAL);
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toMatch(/removed/i);
  });

  it('notices entries being picked out of the block', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    const written = files.read(HOSTS) ?? '';
    files.write(HOSTS, written.replace('0.0.0.0 tiktok.com\r\n', ''));

    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('tiktok.com');
  });

  it('says so when the hosts file is missing entirely', async () => {
    files.files.delete(HOSTS);
    const health = await enforcer().verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
  });
});

describe('the journal', () => {
  it('records the undo before the file is touched', async () => {
    // Ordering is the whole guarantee: a crash between the two must leave
    // something that knows how to clean up.
    const order: string[] = [];
    const watched = new FakeFileStore({ [HOSTS]: ORIGINAL });
    const original = watched.write.bind(watched);
    watched.write = (path: string, contents: string): void => {
      order.push(path === JOURNAL ? 'journal' : path === HOSTS ? 'hosts' : 'backup');
      original(path, contents);
    };

    await new HostsEnforcer({
      files: watched,
      runner,
      journal: new EnforcementJournal(watched, JOURNAL, () => 0),
      hostsPath: HOSTS,
      backupPath: BACKUP,
      endsAtLabel: () => '14:00',
    }).apply(plan());

    expect(order.indexOf('journal')).toBeLessThan(order.indexOf('hosts'));
  });
});

describe('the block parsers', () => {
  it('round-trips the hosts it wrote', () => {
    const block = renderBlock('x', ['a.com', 'b.com'], 'noon');
    expect(hostsInBlock(block)).toEqual(['a.com', 'b.com']);
  });

  it('finds nothing in a file that has no block', () => {
    expect(extractCloakBlock(ORIGINAL)).toBeNull();
    expect(stripCloakBlock(ORIGINAL)).toBe(ORIGINAL);
  });
});
