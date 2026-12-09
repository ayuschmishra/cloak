import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FROZEN_WHILE_LOCKED } from '@cloak/shared';
import { App } from '../App.js';
import { FakeCore } from '../core/FakeCore.js';
import { MemoryShell } from '../core/shell.js';
import { humanDuration as humanDurationText } from '../core/format.js';

afterEach(cleanup);

async function renderApp(
  opts: {
    startLocked?: boolean;
    stopCode?: string | null;
    /** Credited milliseconds on an already-running reset countdown. */
    resetCreditedMs?: number;
  } = {},
) {
  const core = new FakeCore({
    startLocked: opts.startLocked ?? false,
    // A code is set by default, because that is what an install looks like
    // after the first time. Tests about setting one pass `stopCode: null`.
    ...(opts.stopCode === undefined ? {} : { stopCode: opts.stopCode }),
    ...(opts.resetCreditedMs === undefined
      ? {}
      : { resetCreditedMs: opts.resetCreditedMs }),
  });
  const user = userEvent.setup();
  render(<App core={core} />);
  await screen.findByRole('heading', { name: /Active blocks/i });
  return { core, user };
}

type User = ReturnType<typeof userEvent.setup>;

/** The four sidebar tabs, by their exact names. */
async function nav(user: User, name: 'Dashboard' | 'Blocks' | 'Statistics' | 'Settings') {
  await user.click(screen.getByRole('button', { name }));
}

/** A tab along the top of the page, such as Settings › Stop code. */
async function tab(user: User, name: string) {
  await user.click(await screen.findByRole('tab', { name: new RegExp(name) }));
}

/** Switches a block on from the Blocks tab and starts it from the dialog. */
async function startBlock(user: User, name = 'Study', length?: string) {
  await nav(user, 'Blocks');
  await user.click(await screen.findByRole('switch', { name: `${name} block` }));
  const dialog = await screen.findByRole('dialog', { name: `Start '${name}'` });
  if (length !== undefined) {
    await user.click(within(dialog).getByRole('button', { name: length }));
  }
  await user.click(within(dialog).getByRole('button', { name: /Start and lock/ }));
  await screen.findByRole('img', { name: /of the session remaining/ });
}

/** Opens a block's editor — "What does 'Study' block?" — on one of its tabs. */
async function openEditor(user: User, block = 'Study', list?: string) {
  await nav(user, 'Blocks');
  await user.click(await screen.findByRole('button', { name: block }));
  const dialog = await screen.findByRole('dialog', {
    name: `What does '${block}' block?`,
  });
  if (list !== undefined) {
    await user.click(within(dialog).getByRole('tab', { name: list }));
  }
  return dialog;
}

/** Saves an open dialog. */
async function save(user: User, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
}

/** Picks an item from a dialog's Import menu. */
async function importMenu(user: User, dialog: HTMLElement, item: string | RegExp) {
  await user.click(within(dialog).getByRole('button', { name: /^Import/ }));
  await user.click(within(dialog).getByRole('menuitem', { name: item }));
}

/** A file whose text() works, as Electron's Chromium gives — jsdom's File has none. */
function textFile(name: string, text: string): File {
  return Object.assign(new File([text], name, { type: 'text/plain' }), {
    text: () => Promise.resolve(text),
  });
}

describe('shell', () => {
  it('shows a connecting state before the first response arrives', () => {
    const core = new FakeCore();
    render(<App core={core} />);
    expect(screen.getByText(/Connecting to the Cloak service/)).toBeInTheDocument();
  });

  it('lands on the dashboard, with Cold Turkey’s three sections', async () => {
    await renderApp();
    expect(screen.getByRole('heading', { name: /Active blocks/i })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /Today.s upcoming blocks/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /Summary of today.s blocks/i }),
    ).toBeInTheDocument();
    // Kept from Cloak's own dashboard, underneath.
    expect(screen.getByRole('heading', { name: /Focused today/i })).toBeInTheDocument();
  });

  it('has exactly five tabs in the sidebar', async () => {
    await renderApp();
    const sidebar = screen.getByRole('navigation', { name: 'Main' });
    const tabs = within(sidebar)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'))
      .filter((n) => n !== null);
    expect(tabs).toEqual([
      'Dashboard',
      'Blocks',
      'Focus session',
      'Statistics',
      'Settings',
    ]);
  });

  it('shows today from the history, not invented numbers', async () => {
    const { core } = await renderApp();
    const today = new Date(core.state().nowWallClock);
    today.setHours(0, 0, 0, 0);
    const history = await core.request('history.list', {});
    const ranToday = history.filter((h) => h.endedAtWallClock > today.getTime());
    for (const h of ranToday) {
      expect(screen.getAllByText(h.profileName).length).toBeGreaterThan(0);
    }
    if (ranToday.length === 0) {
      expect(screen.getByText(/No blocks have run today/)).toBeInTheDocument();
    }
  });

  it('switches the theme from Settings, and both palettes are applied', async () => {
    const { user } = await renderApp();
    await nav(user, 'Settings');
    await user.selectOptions(screen.getByLabelText('App theme'), 'dark');
    await waitFor(() => expect(document.documentElement.dataset['theme']).toBe('dark'));
    await user.selectOptions(screen.getByLabelText('App theme'), 'light');
    await waitFor(() => expect(document.documentElement.dataset['theme']).toBe('light'));
  });
});

describe('the statistics screen', () => {
  const openStats = async () => {
    const { user, core } = await renderApp();
    await nav(user, 'Statistics');
    await screen.findByText('Session history');
    return { user, core };
  };

  it('has Cold Turkey’s three statistics tabs', async () => {
    await openStats();
    for (const name of ['Block Statistics', 'Website Statistics', 'App Statistics']) {
      expect(screen.getByRole('tab', { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  it('shows the week the service computed, not one it worked out itself', async () => {
    await openStats();
    expect(screen.getByText('21h 40m')).toBeInTheDocument();
  });

  it('labels both kinds of early exit as an early exit, not as themselves', async () => {
    await openStats();
    expect(screen.queryByText(/emergency-unlocked/)).not.toBeInTheDocument();
    expect(screen.queryByText(/cancelled/)).not.toBeInTheDocument();
    expect(screen.getAllByText('ended early').length).toBeGreaterThan(1);
  });

  it('never renders a target, a streak or a grade', async () => {
    await openStats();
    expect(screen.queryByText(/streak|goal|target|on track|you should/i)).toBeNull();
  });

  it('draws one bar per day of the week', async () => {
    await openStats();
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
      expect(
        screen.getByRole('img', { name: new RegExp(`^${day}:`) }),
      ).toBeInTheDocument();
    }
  });

  it('widens to the last 30 days and narrows back to this week', async () => {
    const { user } = await openStats();
    const range = screen.getByLabelText('Date range');
    const rows = () => screen.getAllByText(/^(ran to the end|ended early)$/).length;
    const thisWeek = rows();

    await user.selectOptions(range, 'last-30');
    await waitFor(() => expect(rows()).toBeGreaterThan(thisWeek));
    expect(screen.getAllByRole('img', { name: /^[A-Z][a-z]{2}, / }).length).toBe(30);

    await user.selectOptions(range, 'this-week');
    await waitFor(() => expect(rows()).toBe(thisWeek));
  });

  it('shows the totals the service computed for the range chosen', async () => {
    const { user, core } = await openStats();
    await user.selectOptions(screen.getByLabelText('Date range'), 'last-week');

    const now = core.state().nowWallClock;
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) - 7);
    const until = new Date(monday);
    until.setDate(until.getDate() + 7);
    const expected = await core.request('stats.range', {
      fromWallClock: monday.getTime(),
      untilWallClock: until.getTime(),
    });
    expect(expected.sessions).toBeGreaterThan(0);
    expect(
      await screen.findByText(humanDurationText(expected.focusedMs)),
    ).toBeInTheDocument();
  });

  it('takes two dates, and says so when they are the wrong way round', async () => {
    const { user } = await openStats();
    await user.selectOptions(screen.getByLabelText('Date range'), 'custom');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-09-05' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-09-01' } });
    expect(
      await screen.findByText(/Pick two dates, the second on or after the first/),
    ).toBeInTheDocument();
  });
});

describe('website and app time (batch 4)', () => {
  const openStats = async (which: 'Website' | 'App') => {
    const r = await renderApp();
    await nav(r.user, 'Statistics');
    await screen.findByText('Session history');
    await tab(r.user, `${which} Statistics`);
    return r;
  };
  const card = (title: string) =>
    screen
      .getByText(title, { selector: '.card-title' })
      .closest('section') as HTMLElement;

  it('lists the top five websites, and all of them on request', async () => {
    const { user } = await openStats('Website');
    const sites = card('Time spent using websites');
    const rowsIn = (el: HTMLElement) => within(el).getAllByText(/ · \d+×$/).length;
    expect(rowsIn(sites)).toBe(5);
    await user.click(within(sites).getByRole('button', { name: 'All' }));
    expect(rowsIn(sites)).toBeGreaterThan(5);
  });

  it('lists app time on its own tab', async () => {
    await openStats('App');
    expect(
      within(card('Time spent using apps')).getByText('code.exe'),
    ).toBeInTheDocument();
  });

  it('searches by name', async () => {
    const { user } = await openStats('Website');
    const sites = card('Time spent using websites');
    await user.type(within(sites).getByLabelText('Search websites'), 'arxiv');
    expect(within(sites).getByText('arxiv.org')).toBeInTheDocument();
    expect(within(sites).queryByText('github.com')).toBeNull();
  });

  it('deletes website and app time only after a second, explicit yes', async () => {
    const { user, core } = await openStats('Website');
    await user.click(screen.getByRole('button', { name: /Delete website and app time/ }));
    expect(
      (await core.request('activity.topTargets', { kind: 'site' })).length,
    ).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(await screen.findByText(/Website and app time deleted/)).toBeInTheDocument();
    expect(await core.request('activity.topTargets', { kind: 'site' })).toEqual([]);
    expect((await core.request('history.list', {})).length).toBeGreaterThan(0);
  });
});

describe('the first day of the week (batch 4)', () => {
  it('reorders the week everywhere, from Settings', async () => {
    const { user } = await renderApp();
    await nav(user, 'Settings');
    await user.selectOptions(screen.getByLabelText('First day of the week'), '0');

    await nav(user, 'Statistics');
    await screen.findByText('Session history');
    const bars = screen.getAllByRole('img', { name: /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat):/ });
    expect(bars[0]?.getAttribute('aria-label')).toMatch(/^Sun:/);
  });
});

// ── a block's schedule ──────────────────────────────────────────────────────

describe('a block’s schedule', () => {
  const openSchedule = async (opts: Parameters<typeof renderApp>[0] = {}) => {
    const r = await renderApp(opts);
    await nav(r.user, 'Blocks');
    const row = (await screen.findByRole('button', { name: 'Study' })).closest(
      '.ct-block',
    ) as HTMLElement;
    await r.user.click(
      within(row).getByRole('button', { name: /Scheduled|Blocked at all times/ }),
    );
    const dialog = await screen.findByRole('dialog', { name: /When is 'Study' blocked/ });
    return { ...r, dialog };
  };

  it('draws the block’s slots on a weekly grid', async () => {
    const { dialog, core } = await openSchedule();
    const mine = (await core.request('schedules.list', undefined)).filter(
      (r) => r.profileId === 'builtin-study',
    );
    expect(mine.length).toBeGreaterThan(0);
    // One button per day the slot is on.
    const slots = within(dialog).getAllByRole('button', {
      name: /\d\d:\d\d to \d\d:\d\d/,
    });
    expect(slots.length).toBe(mine.reduce((n, r) => n + r.daysOfWeek.length, 0));
  });

  it('adds a time slot and says when the block will next start', async () => {
    const { core, user, dialog } = await openSchedule();
    await user.click(within(dialog).getByRole('button', { name: /Add time slot/ }));
    await user.clear(within(dialog).getByLabelText('Slot name'));
    await user.type(within(dialog).getByLabelText('Slot name'), 'Evening reading');
    await user.click(within(dialog).getByRole('button', { name: /Save slot/ }));

    await waitFor(async () => {
      const rules = await core.request('schedules.list', undefined);
      expect(rules.some((r) => r.label === 'Evening reading')).toBe(true);
    });
    expect(within(dialog).getByText(/Next start:/)).toBeInTheDocument();
  });

  it('saves a slot for one date instead of weekdays', async () => {
    const { core, user, dialog } = await openSchedule();
    await user.click(within(dialog).getByRole('button', { name: /Add time slot/ }));
    const repeats = within(dialog).getByRole('group', { name: 'Repeats' });
    await user.click(within(repeats).getByRole('button', { name: 'One time' }));
    fireEvent.change(within(dialog).getByLabelText('Date'), {
      target: { value: '2026-09-20' },
    });
    await user.click(within(dialog).getByRole('button', { name: /Save slot/ }));

    await waitFor(async () => {
      const rules = await core.request('schedules.list', undefined);
      expect(rules.find((r) => r.date === '2026-09-20')).toMatchObject({
        daysOfWeek: [],
      });
    });
    expect(await within(dialog).findByText('One-time slots')).toBeInTheDocument();
  });

  it('refuses a slot that could never fire', async () => {
    const { user, dialog } = await openSchedule();
    await user.click(within(dialog).getByRole('button', { name: /Add time slot/ }));
    fireEvent.change(within(dialog).getByLabelText('Ends'), {
      target: { value: '09:00' },
    });
    expect(
      await within(dialog).findByText(/starts and ends at the same minute/),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Save slot/ })).toBeDisabled();
  });

  it('says plainly that times follow the clock and a busy slot is skipped', async () => {
    const { dialog } = await openSchedule();
    expect(
      within(dialog).getByText(/Times follow your computer.s clock/),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/is skipped/)).toBeInTheDocument();
  });

  it('turns the sign-in autostart on, and the service keeps it', async () => {
    const { user, core, dialog } = await openSchedule();
    await user.click(
      within(dialog).getByRole('checkbox', { name: /Start a session when I sign in/ }),
    );
    await user.click(within(dialog).getByRole('button', { name: '1h 30m' }));
    await user.click(within(dialog).getByRole('button', { name: /^Save$/ }));
    expect(
      await within(dialog).findByText(/Saved\. Cloak starts this session/),
    ).toBeInTheDocument();
    expect(await core.request('autostart.get', undefined)).toMatchObject({
      enabled: true,
      profileId: 'builtin-study',
      durationMs: 90 * 60_000,
    });
  });

  it('offers no editing during a session', async () => {
    const { dialog } = await openSchedule({ startLocked: true });
    expect(within(dialog).queryByRole('button', { name: /Add time slot/ })).toBeNull();
    expect(
      within(dialog).getByRole('checkbox', { name: /Start a session when I sign in/ }),
    ).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: /^Save$/ })).toBeNull();
  });
});

describe('a service the window cannot reach', () => {
  /**
   * The state every packaged build of Cloak would have been in, because the
   * transport did not exist: the renderer ran against a fake in every build and
   * the main process answered every request by throwing. There was no way to
   * reach this screen, so there was no screen.
   */
  const renderOffline = async () => {
    const core = new FakeCore({ unreachable: 'The Cloak service is not running.' });
    const user = userEvent.setup();
    render(<App core={core} />);
    await screen.findByRole('heading', { name: /cannot reach its service/i });
    return { core, user };
  };

  it('says the service is unreachable rather than sitting on "connecting"', async () => {
    await renderOffline();
    expect(screen.queryByText(/Connecting to the Cloak service/)).not.toBeInTheDocument();
  });

  it('says a running session is unaffected, because it is', async () => {
    await renderOffline();
    // The session lives in the service. A window that cannot see it must not
    // imply it has stopped — that is the one thing a user in this state would
    // most want to know and most easily get wrong.
    expect(screen.getByText(/unaffected/i)).toBeInTheDocument();
  });

  it('reports what actually went wrong', async () => {
    await renderOffline();
    expect(screen.getByText(/The Cloak service is not running/)).toBeInTheDocument();
  });

  it('offers a way to try again', async () => {
    const { user } = await renderOffline();
    await user.click(screen.getByRole('button', { name: /try again/i }));
    // Still offline, so still on this screen — but it tried, rather than
    // silently doing nothing.
    expect(
      await screen.findByRole('heading', { name: /cannot reach its service/i }),
    ).toBeInTheDocument();
  });

  it('shows no dashboard, and claims nothing about the machine', async () => {
    await renderOffline();
    expect(
      screen.queryByRole('heading', { name: /Active blocks/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/No active blocks right now/i)).not.toBeInTheDocument();
  });
});

describe('the failed state', () => {
  /**
   * The state phase 3 found and phase 5 could not build a screen for: the
   * service came back not knowing what the last run left on the machine.
   */
  const renderFailed = async (
    opts: { recoveryFails?: string; resetCreditedMs?: number } = {},
  ) => {
    const core = new FakeCore({
      startFailed: true,
      ...(opts.recoveryFails === undefined ? {} : { recoveryFails: opts.recoveryFails }),
      ...(opts.resetCreditedMs === undefined
        ? {}
        : { resetCreditedMs: opts.resetCreditedMs }),
    });
    const user = userEvent.setup();
    render(<App core={core} />);
    await screen.findByRole('heading', {
      name: /could not finish putting your machine back/i,
    });
    return { core, user };
  };

  it('says plainly that Cloak does not know what is still applied', async () => {
    await renderFailed();
    expect(
      screen.getByText(/does not know which of them are still applied/i),
    ).toBeInTheDocument();
  });

  it('shows nothing else — no navigation, no dashboard', async () => {
    await renderFailed();
    // The whole shell is gone. Offering a route to the dashboard would say the
    // dashboard is describing something true, and it is not.
    expect(
      screen.queryByRole('heading', { name: /Active blocks/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Blocks' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('reports the specific failure the core gave it', async () => {
    await renderFailed();
    expect(screen.getByText(/could not write/i)).toBeInTheDocument();
  });

  it('recovers, and the interface comes back', async () => {
    const { user } = await renderFailed();
    await user.click(screen.getByRole('button', { name: /Undo and restore/i }));
    expect(
      await screen.findByRole('heading', { name: /Active blocks/i }),
    ).toBeInTheDocument();
  });

  it('offers the manual commands even before anything is tried', async () => {
    await renderFailed();
    // R1's last resort: the way out must not depend on Cloak's own code, which
    // is the thing that has just proved unreliable.
    const commands = screen.getByText(/Remove-NetFirewallRule -Group 'Cloak'/);
    // All three, in one block the user can copy: firewall, firewall defaults,
    // hosts. Two of the three would leave the machine half restored.
    expect(commands).toHaveTextContent(/Set-NetFirewallProfile/);
    expect(commands).toHaveTextContent(/drivers\\etc\\hosts/);
  });

  it('keeps offering them when recovery itself fails, and says why', async () => {
    const { user } = await renderFailed({ recoveryFails: 'the hosts file is read-only' });
    await user.click(screen.getByRole('button', { name: /Undo and restore/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/that did not work/i);
    expect(alert).toHaveTextContent(/read-only/);
    expect(screen.getByText(/Remove-NetFirewallRule -Group 'Cloak'/)).toBeInTheDocument();
  });

  it('does not claim success it cannot verify', async () => {
    const { user } = await renderFailed({ recoveryFails: 'nope' });
    await user.click(screen.getByRole('button', { name: /Undo and restore/i }));
    await screen.findByRole('alert');
    expect(screen.queryByText(/restored|all clear|success/i)).not.toBeInTheDocument();
  });

  /*
   * This screen bypasses the whole shell, and the reset lives in the shell.
   *
   * That combination is how the guaranteed exit came to be unreachable from the
   * one screen that needs it most: `App` returns the failed screen before the
   * layout that carries the modal is ever built, so a single instance at the
   * bottom of the tree opened nothing here. The fix is a second instance inside
   * this branch, and these two tests are the reason it cannot be factored away
   * again as an apparent duplication.
   */
  it('offers the 48-hour reset, which needs no session to end', async () => {
    const { user } = await renderFailed();
    await user.click(screen.getByRole('button', { name: /Open the 48-hour reset/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Master reset' });
    expect(within(dialog).getByText('Forgotten your stop code?')).toBeInTheDocument();
    // No session, so no session to return to — the prominent action is just a
    // way back out of the dialog.
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: /Return to focus session/ }),
    ).toBeNull();
  });

  it('shows a countdown already running rather than offering to start one', async () => {
    const { user } = await renderFailed({ resetCreditedMs: 12 * 60 * 60 * 1000 });
    await user.click(screen.getByRole('button', { name: /See the reset countdown/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Master reset' });
    expect(within(dialog).getByText('36:00:00')).toBeInTheDocument();
  });
});

describe('R5 — a locked session offers no way to weaken itself', () => {
  it('keeps every tab reachable during a session', async () => {
    await renderApp({ startLocked: true });
    for (const name of ['Dashboard', 'Blocks', 'Statistics', 'Settings']) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }
  });

  it('lets no other block be switched on while one is running', async () => {
    const { user } = await renderApp({ startLocked: true });
    await nav(user, 'Blocks');
    expect(await screen.findByRole('switch', { name: 'Study block' })).toBeChecked();
    for (const name of ['Deep Work', 'Coding', 'Light Focus']) {
      expect(screen.getByRole('switch', { name: `${name} block` })).toBeDisabled();
    }
    // No new block, no rename, no delete while it runs.
    expect(screen.queryByRole('button', { name: 'New block' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rename / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
  });

  it('switching the running block off asks for the stop code, nothing else', async () => {
    const { user } = await renderApp({ startLocked: true });
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('switch', { name: 'Study block' }));
    expect(
      await screen.findByRole('dialog', { name: /End session with your stop code/ }),
    ).toBeInTheDocument();
  });

  it('lets Settings be opened mid-session, with nothing on it changeable', async () => {
    const { user } = await renderApp({ startLocked: true, stopCode: null });
    await nav(user, 'Settings');
    await tab(user, 'Stop code');
    await screen.findByText(/cannot be changed until it ends/);
    expect(screen.getByLabelText('Stop code')).toBeDisabled();
    expect(screen.getByLabelText('Confirm stop code')).toBeDisabled();
    expect(screen.getByRole('button', { name: /Set stop code/ })).toBeDisabled();
    expect(screen.getByText('The two ways out')).toBeInTheDocument();
  });

  it('renders no pause, end, or extend control on the dashboard', async () => {
    await renderApp({ startLocked: true });
    for (const forbidden of [
      /^pause/i,
      /^end session/i,
      /^extend/i,
      /^stop/i,
      /^cancel session/i,
    ]) {
      expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    }
    expect(screen.getByRole('button', { name: /48-hour reset/ })).toBeInTheDocument();
  });

  it('the core refuses every frozen request, so the UI cannot route around it', async () => {
    const core = new FakeCore({ startLocked: true });
    for (const method of FROZEN_WHILE_LOCKED) {
      await expect(core.request(method, undefined as never)).rejects.toMatchObject({
        code: 'E_SESSION_FROZEN',
      });
    }
  });
});

describe('you have to set a stop code before you can start', () => {
  const openStart = async (stopCode: string | null) => {
    const { user } = await renderApp({ stopCode });
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('switch', { name: 'Study block' }));
    const dialog = await screen.findByRole('dialog', { name: "Start 'Study'" });
    return { user, dialog };
  };

  it('says so plainly, and does not offer Start at all', async () => {
    const { dialog } = await openStart(null);
    expect(
      within(dialog).getByRole('button', { name: /Set a stop code first/ }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Start and lock/ })).toBeNull();
  });

  it('explains why it matters rather than just refusing', async () => {
    const { dialog } = await openStart(null);
    expect(
      within(dialog).getByText(/nothing but the 48-hour reset could end it early/),
    ).toBeInTheDocument();
  });

  it('offers the way to fix it, one click away', async () => {
    const { user, dialog } = await openStart(null);
    await user.click(
      within(dialog).getByRole('button', { name: /Set a stop code first/ }),
    );
    expect(await screen.findByLabelText('Stop code')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Stop code/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('does not nag once a code exists', async () => {
    const { dialog } = await openStart('2468');
    expect(
      within(dialog).queryByRole('button', { name: /Set a stop code first/ }),
    ).toBeNull();
    expect(
      within(dialog).getByRole('button', { name: /Start and lock/ }),
    ).toBeInTheDocument();
  });

  it('lets the code be set and then starts, in one go', async () => {
    const { user, dialog } = await openStart(null);
    await user.click(
      within(dialog).getByRole('button', { name: /Set a stop code first/ }),
    );
    await user.type(await screen.findByLabelText('Stop code'), '4821');
    await user.type(screen.getByLabelText('Confirm stop code'), '4821');
    await user.click(screen.getByRole('button', { name: /Set stop code/ }));
    await screen.findByText(/Stop code saved/);

    await startBlock(user);
    expect(screen.getByRole('button', { name: /End with your PIN/ })).toBeInTheDocument();
  });
});

describe('starting a block', () => {
  it('starts and shows a running countdown on the dashboard', async () => {
    const { user } = await renderApp();
    await startBlock(user, 'Study', '45 min');
    expect(screen.getAllByText(/00:4[45]:/).length).toBeGreaterThan(0);
    // The running block's row is in Active blocks, edged in green.
    const row = screen
      .getByText('Study', { selector: '.ct-block-name' })
      .closest('.ct-block');
    expect(row).toHaveClass('running');
  });

  it('can be told to run until a time instead of for a length', async () => {
    const { user, core } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('switch', { name: 'Study block' }));
    const dialog = await screen.findByRole('dialog', { name: "Start 'Study'" });
    await user.click(within(dialog).getByRole('radio', { name: 'Until a time' }));
    const now = new Date(core.state().nowWallClock);
    const target = new Date(now.getTime() + 90 * 60_000);
    const hhmm = `${String(target.getHours()).padStart(2, '0')}:${String(target.getMinutes()).padStart(2, '0')}`;
    fireEvent.change(within(dialog).getByLabelText('Lock until'), {
      target: { value: hhmm },
    });
    await user.click(within(dialog).getByRole('button', { name: /Start and lock/ }));
    await waitFor(() => expect(core.state().sessionState).toBe('locked'));
    expect(core.state().snapshot?.durationMs).toBe(90 * 60_000);
  });

  it('spells out what will be impossible before the user commits', async () => {
    const { user } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('switch', { name: 'Study block' }));
    const dialog = await screen.findByRole('dialog', { name: "Start 'Study'" });
    expect(
      within(dialog).getByText(/can.t be edited, shortened or switched off/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/closing Cloak or restarting won.t end it/),
    ).toBeInTheDocument();
  });

  it('promises the guaranteed exit up front rather than hiding it', async () => {
    const { user } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('switch', { name: 'Study block' }));
    const dialog = await screen.findByRole('dialog', { name: "Start 'Study'" });
    expect(
      within(dialog).getByText(
        /The 48-hour reset always works, even if you forget your code/,
      ),
    ).toBeInTheDocument();
  });

  it('opens the start dialog with the tray’s length filled in', async () => {
    const core = new FakeCore();
    const listeners: ((m: number) => void)[] = [];
    Object.assign(core, {
      onQuickStart: (fn: (m: number) => void) => {
        listeners.push(fn);
        return () => undefined;
      },
    });
    render(<App core={core} />);
    await screen.findByRole('heading', { name: /Active blocks/i });
    act(() => listeners.forEach((fn) => fn(45)));
    const dialog = await screen.findByRole('dialog', { name: "Start 'Study'" });
    expect(within(dialog).getByLabelText('Custom duration in minutes')).toHaveValue(45);
    // It does not start by itself.
    expect(core.state().sessionState).toBe('idle');
  });
});

describe('the 48-hour reset', () => {
  /* Written out by hand on purpose — see the original rationale in R9. */
  const RESET_MS = 48 * 60 * 60 * 1000;

  async function openReset(opts: { resetCreditedMs?: number } = {}) {
    const { core, user } = await renderApp({ startLocked: true, ...opts });
    await user.click(
      await screen.findByRole('button', { name: /48-hour reset|Reset in progress/ }),
    );
    return {
      core,
      user,
      dialog: await screen.findByRole('dialog', { name: 'Master reset' }),
    };
  }

  it('asks for nothing: no reason, no phrase, no password, no hold', async () => {
    const { dialog } = await openReset();
    expect(within(dialog).getByText('Forgotten your stop code?')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(within(dialog).queryByLabelText(/reason/i)).toBeNull();
    expect(within(dialog).queryByLabelText(/phrase/i)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /press and hold/i })).toBeNull();
  });

  it('says what it costs before it is started, including the offline cap', async () => {
    const { dialog } = await openReset();
    expect(within(dialog).getByText(/No code needed/)).toHaveTextContent('48 hours');
    expect(
      within(dialog).getByText(
        /Up to 24 of the hours can pass while your computer is off/i,
      ),
    ).toBeInTheDocument();
  });

  it('offers returning to the session as the prominent action', async () => {
    const { dialog } = await openReset();
    expect(
      within(dialog).getByRole('button', { name: /Return to focus session/ }),
    ).toBeInTheDocument();
  });

  it('closing it leaves the session running and starts nothing', async () => {
    const { core, user, dialog } = await openReset();
    await user.click(
      within(dialog).getByRole('button', { name: /Return to focus session/ }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      screen.getByRole('img', { name: /of the session remaining/ }),
    ).toBeInTheDocument();
    expect(core.state().reset.kind).toBe('not-started');
  });

  it('starting it shows a countdown from the full 48 hours', async () => {
    const { core, user, dialog } = await openReset();
    await user.click(
      within(dialog).getByRole('button', { name: 'Start the 48-hour reset' }),
    );
    expect(await within(dialog).findByText('Reset in progress')).toBeInTheDocument();
    expect(within(dialog).getByText('48:00:00')).toBeInTheDocument();
    expect(core.state().reset.kind).toBe('running');
  });

  it('keeps the session running while the countdown does', async () => {
    const { core, user, dialog } = await openReset();
    await user.click(
      within(dialog).getByRole('button', { name: 'Start the 48-hour reset' }),
    );
    await within(dialog).findByText('Reset in progress');
    expect(core.state().sessionState).toBe('locked');
    expect(core.state().stopCode.configured).toBe(true);
  });

  it('never moves the countdown on its own between pushes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const core = new FakeCore({
        startLocked: true,
        resetCreditedMs: 8 * 60 * 60 * 1000,
      });
      render(<App core={core} />);
      await screen.findByRole('heading', { name: /Active blocks/i });
      await user.click(await screen.findByRole('button', { name: /Reset in progress/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Master reset' });
      expect(within(dialog).getByText('40:00:00')).toBeInTheDocument();

      // Async on purpose: only act's asynchronous path drains the microtasks the
      // flushed setState lands in.
      await act(async () => {
        vi.advanceTimersByTime(30_000);
        await Promise.resolve();
      });
      expect(within(dialog).getByText('40:00:00')).toBeInTheDocument();
      expect(within(dialog).getByText(/last update \d+s ago/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a second start does not cost the user the time already waited', async () => {
    const core = new FakeCore({ startLocked: true });
    await core.request('reset.start', undefined);
    core.advance(3 * 60 * 60 * 1000);
    const again = await core.request('reset.start', undefined);
    expect(again.kind).toBe('running');
    if (again.kind !== 'running') throw new Error('unreachable');
    expect(again.progress.creditedMs).toBe(3 * 60 * 60 * 1000);
  });

  it('confirms before cancelling, and shows what cancelling costs', async () => {
    const { user, dialog } = await openReset({ resetCreditedMs: 47 * 60 * 60 * 1000 });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the reset' }));
    const warning = within(dialog).getByText(/Cancelling starts again from zero/);
    expect(warning).toHaveTextContent('01:00:00');
    expect(warning).toHaveTextContent('48h');
    expect(
      within(dialog).getByRole('button', { name: 'Keep waiting' }),
    ).toBeInTheDocument();
  });

  it('keeping waiting keeps the countdown exactly where it was', async () => {
    const { core, user, dialog } = await openReset({
      resetCreditedMs: 47 * 60 * 60 * 1000,
    });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the reset' }));
    await user.click(within(dialog).getByRole('button', { name: 'Keep waiting' }));
    const status = core.state().reset;
    expect(status.kind).toBe('running');
    if (status.kind !== 'running') throw new Error('unreachable');
    expect(status.progress.creditedMs).toBe(47 * 60 * 60 * 1000);
  });

  it('cancelling for real abandons the countdown', async () => {
    const { core, user, dialog } = await openReset({ resetCreditedMs: 60 * 60 * 1000 });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the reset' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel the reset' }));
    await waitFor(() => expect(core.state().reset.kind).toBe('not-started'));
    expect(core.state().sessionState).toBe('locked');
  });

  it('releases the machine by itself when the wait is over', async () => {
    const { core } = await openReset({ resetCreditedMs: RESET_MS - 1000 });
    core.advance(1000);
    await waitFor(() => expect(core.state().sessionState).toBe('idle'));
    expect(core.state().reset.kind).toBe('not-started');
    expect(core.state().stopCode.configured).toBe(false);
    expect(await screen.findByText(/No active blocks right now/)).toBeInTheDocument();
  });

  it('refuses to be finished early, and says the wait is the mechanism', async () => {
    const core = new FakeCore({
      startLocked: true,
      resetCreditedMs: 47 * 60 * 60 * 1000,
    });
    await expect(core.request('reset.complete', undefined)).rejects.toMatchObject({
      code: 'E_RESET_NOT_READY',
    });
    expect(core.state().sessionState).toBe('locked');
  });

  it('is reachable from Settings with no session running at all', async () => {
    const { user } = await renderApp();
    await nav(user, 'Settings');
    await tab(user, 'Recovery');
    await user.click(screen.getByRole('button', { name: /Open the 48-hour reset/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Master reset' });
    expect(within(dialog).getByText('Forgotten your stop code?')).toBeInTheDocument();
  });
});

describe('the countdown bar', () => {
  const percent = (): number => {
    const bar = screen.getByRole('img', { name: /of the session remaining/ });
    return Number(/(\d+)%/.exec(bar.getAttribute('aria-label') ?? '')?.[1] ?? -1);
  };

  it('draws exactly what is LEFT, not what has elapsed', async () => {
    const { core } = await renderApp({ startLocked: true });
    const progress = core.state().progress;
    expect(progress).not.toBeNull();
    expect(percent()).toBe(Math.round((1 - progress!.fraction) * 100));
    expect(percent() + Math.round(progress!.fraction * 100)).toBe(100);
  });

  it('empties as the session runs down', async () => {
    const { core } = await renderApp({ startLocked: true });
    const before = percent();
    core.advance(30 * 60_000);
    await waitFor(() => expect(percent()).toBeLessThan(before));
  });

  it('is empty, not full, when the session is over', async () => {
    const { core } = await renderApp({ startLocked: true });
    core.advance(10 * 60 * 60_000);
    await waitFor(() => {
      const bar = screen.queryByRole('img', { name: /of the session remaining/ });
      // Either the bar has drained to nothing or the block has ended and gone.
      if (bar !== null) expect(percent()).toBe(0);
    });
  });
});

describe('honesty about what Cloak does', () => {
  it('tells the user that closing the window will not end the session', async () => {
    await renderApp({ startLocked: true });
    expect(
      screen.getByText(/Closing this window won.t end the session/),
    ).toBeInTheDocument();
  });

  it('shows which protections are actually on for the chosen level', async () => {
    const { user } = await renderApp();
    await nav(user, 'Blocks');
    await screen.findByRole('heading', { name: /Website & App Blocks/i });
    await user.click(
      within(rowOf('Study')).getByRole('button', { name: 'Strict lockdown' }),
    );
    const dialog = await screen.findByRole('dialog', { name: "How strict is 'Study'?" });
    // Strict has no VPN resistance; the dialog must not imply otherwise.
    expect(
      within(dialog).getByText('VPNs and proxies blocked').closest('li'),
    ).not.toHaveClass('on');
    expect(within(dialog).getByText('Blocked apps are closed').closest('li')).toHaveClass(
      'on',
    );
  });
});

describe('the stop code', () => {
  async function setCode(user: User, code = '4821'): Promise<void> {
    await nav(user, 'Settings');
    await tab(user, 'Stop code');
    await user.type(await screen.findByLabelText('Stop code'), code);
    await user.type(screen.getByLabelText('Confirm stop code'), code);
    await user.click(screen.getByRole('button', { name: /Set stop code/ }));
    await screen.findByText(/Stop code saved/);
  }

  it('is not offered on the dashboard when none is set', async () => {
    await renderApp({ startLocked: true, stopCode: null });
    expect(screen.queryByRole('button', { name: /End with your/ })).toBeNull();
    expect(screen.getByText(/the 48-hour reset is its only exit/)).toBeInTheDocument();
  });

  it('is set between sessions and then ends the next one', async () => {
    const { user } = await renderApp({ stopCode: null });
    await setCode(user);
    await startBlock(user, 'Study', '45 min');

    await user.click(screen.getByRole('button', { name: /End with your PIN/ }));
    await screen.findByRole('dialog', { name: /End session with your stop code/ });
    await user.type(screen.getByLabelText('Stop PIN'), '4821');
    await user.click(screen.getByRole('button', { name: 'End session' }));

    expect(await screen.findByText(/No active blocks right now/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeEnabled();
  });

  it('keeps the session running when the code is wrong', async () => {
    const { user } = await renderApp({ stopCode: null });
    await setCode(user);
    await startBlock(user, 'Study', '45 min');

    await user.click(screen.getByRole('button', { name: /End with your PIN/ }));
    await user.type(await screen.findByLabelText('Stop PIN'), '0000');
    await user.click(screen.getByRole('button', { name: 'End session' }));

    expect(await screen.findByText(/PIN is not correct/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Keep going/ }));
    expect(
      screen.getByRole('img', { name: /of the session remaining/ }),
    ).toBeInTheDocument();
  });

  it('always points at the 48-hour reset as well — design rule R1', async () => {
    const { user } = await renderApp({ stopCode: null });
    await setCode(user);
    await startBlock(user, 'Study', '45 min');
    await user.click(screen.getByRole('button', { name: /End with your PIN/ }));
    expect(
      await screen.findByText(
        /Forgotten it\? You can still get out with the 48-hour reset/,
      ),
    ).toBeInTheDocument();
    const dialog = await screen.findByRole('dialog', {
      name: /End session with your stop code/,
    });
    await user.click(within(dialog).getByRole('button', { name: /^48-hour reset$/ }));
    expect(
      await screen.findByRole('dialog', { name: 'Master reset' }),
    ).toBeInTheDocument();
  });

  it('refuses a PIN that is too short, before it ever reaches the core', async () => {
    const { user } = await renderApp({ stopCode: null });
    await nav(user, 'Settings');
    await tab(user, 'Stop code');
    await user.type(await screen.findByLabelText('Stop code'), '12');
    await user.type(screen.getByLabelText('Confirm stop code'), '12');
    await user.click(screen.getByRole('button', { name: /Set stop code/ }));
    expect(await screen.findByText(/at least 4 digits/)).toBeInTheDocument();
  });

  it('catches a mistyped confirmation', async () => {
    const { user } = await renderApp({ stopCode: null });
    await nav(user, 'Settings');
    await tab(user, 'Stop code');
    await user.type(await screen.findByLabelText('Stop code'), '4821');
    await user.type(screen.getByLabelText('Confirm stop code'), '4822');
    await user.click(screen.getByRole('button', { name: /Set stop code/ }));
    expect(await screen.findByText(/do not match/)).toBeInTheDocument();
  });

  it('needs the current code before it can be removed', async () => {
    const { user } = await renderApp({ stopCode: null });
    await setCode(user);
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await user.type(await screen.findByLabelText('Current stop code'), '0000');
    await user.click(screen.getByRole('button', { name: /Remove stop code/ }));
    expect(await screen.findByText(/PIN is not correct/)).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Current stop code'));
    await user.type(screen.getByLabelText('Current stop code'), '4821');
    await user.click(screen.getByRole('button', { name: /Remove stop code/ }));
    expect(await screen.findByText(/only way out/)).toBeInTheDocument();
  });
});

// ── the app's own settings, hints and the extension button ─────────────────

describe('startup, window and notification settings', () => {
  const renderWithShell = async (
    shell: MemoryShell,
    opts: { startLocked?: boolean; tab?: string } = {},
  ) => {
    const core = new FakeCore({ startLocked: opts.startLocked ?? false });
    const user = userEvent.setup();
    render(<App core={core} shell={shell} />);
    await screen.findByRole('heading', { name: /Active blocks/i });
    await nav(user, 'Settings');
    if (opts.tab !== undefined) await tab(user, opts.tab);
    return { core, user };
  };

  it('has Cold Turkey’s settings tabs', async () => {
    await renderWithShell(new MemoryShell());
    for (const name of ['Preferences', 'Notifications', 'Stop code', 'Recovery']) {
      expect(screen.getByRole('tab', { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  it('keeps sign-in launch unavailable outside an installed build, and says so', async () => {
    await renderWithShell(new MemoryShell());
    await screen.findByText('Startup and window');
    expect(
      screen.getByRole('checkbox', { name: /Open Cloak when I sign in/ }),
    ).toBeDisabled();
    expect(screen.getByText(/Available in the installed app/)).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: /Start in the notification area/ }),
    ).toBeDisabled();
  });

  it('turns sign-in launch on, which unlocks starting in the tray', async () => {
    const shell = new MemoryShell({ launchAtSignInAvailable: true });
    const { user } = await renderWithShell(shell);
    await screen.findByText('Startup and window');
    await user.click(screen.getByRole('checkbox', { name: /Open Cloak when I sign in/ }));
    const tray = screen.getByRole('checkbox', { name: /Start in the notification area/ });
    await waitFor(() => expect(tray).toBeEnabled());
    await user.click(tray);
    await waitFor(async () => {
      const s = await shell.get();
      expect(s.launchAtSignIn).toBe(true);
      expect(s.settings.startInTray).toBe(true);
    });
  });

  it('switches a notification off and keeps the others', async () => {
    const shell = new MemoryShell();
    const { user } = await renderWithShell(shell, { tab: 'Notifications' });
    await user.click(
      await screen.findByRole('checkbox', { name: /When Cloak closes a blocked app/ }),
    );
    await waitFor(async () => {
      const n = (await shell.get()).settings.notifications;
      expect(n.appBlocked).toBe(false);
      expect(n.sessionEnded).toBe(true);
    });
  });

  it('checks the warning minutes, and saves them largest first', async () => {
    const shell = new MemoryShell();
    const { user } = await renderWithShell(shell, { tab: 'Notifications' });
    const field = await screen.findByLabelText('Minutes before the session');

    await user.clear(field);
    await user.type(field, '5, soon{Enter}');
    expect(await screen.findByText(/Whole minutes from 1 to 720/)).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, '5, 30{Enter}');
    await waitFor(async () =>
      expect((await shell.get()).settings.notifications.scheduleWarningMinutes).toEqual([
        30, 5,
      ]),
    );
    expect(screen.queryByText(/Whole minutes from 1 to 720/)).toBeNull();
  });

  it('stays editable during a session, unlike the stop code', async () => {
    const { user } = await renderWithShell(new MemoryShell(), { startLocked: true });
    expect(
      await screen.findByRole('checkbox', {
        name: /Keep Cloak in the notification area/,
      }),
    ).toBeEnabled();
    await tab(user, 'Notifications');
    expect(
      await screen.findByRole('checkbox', { name: /When a session ends/ }),
    ).toBeEnabled();
  });
});

describe('dashboard hints and the extension button', () => {
  it('shows a connected extension at the bottom of the sidebar', async () => {
    await renderApp();
    const sidebar = screen.getByRole('navigation', { name: 'Main' });
    expect(within(sidebar).getByText('Extension connected')).toBeInTheDocument();
  });

  it('says so when the extension has never been heard from, until dismissed', async () => {
    const { core, user } = await renderApp();
    act(() => core.setFilterRunning(false));
    expect(
      await screen.findByText(/Cloak has not heard from its browser extension/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Fix extension/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Don’t show again/ }));
    expect(
      screen.queryByText(/Cloak has not heard from its browser extension/),
    ).toBeNull();

    // Dismissing switched the hint off in Settings, where it can come back.
    await nav(user, 'Settings');
    const toggle = await screen.findByRole('checkbox', {
      name: /When the browser extension is not connected/,
    });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await nav(user, 'Dashboard');
    expect(
      await screen.findByText(/Cloak has not heard from its browser extension/),
    ).toBeInTheDocument();
  });

  it('names the gap and what to do when a Strict session loses filtering', async () => {
    const { core } = await renderApp({ startLocked: true });
    act(() => core.setFilterRunning(false));
    expect(
      await screen.findByText(/Website filtering is off for this session/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Filtering is off/ })).toBeInTheDocument();
  });
});

// ── blocks and their editor ─────────────────────────────────────────────────

const rowOf = (name: string): HTMLElement =>
  screen.getByRole('button', { name }).closest('.ct-block') as HTMLElement;

const policyOf = async (core: FakeCore, i = 0) =>
  (await core.request('profiles.list', undefined))[i]?.policy;

describe('the blocks list', () => {
  it('shows one row per block, each with Cold Turkey’s four links', async () => {
    const { user } = await renderApp();
    await nav(user, 'Blocks');
    await screen.findByRole('heading', { name: /Website & App Blocks/i });
    const row = rowOf('Study');
    expect(within(row).getByRole('switch', { name: 'Study block' })).not.toBeChecked();
    expect(
      within(row).getByRole('button', { name: /Scheduled|Blocked at all times/ }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: /breaks|Allowance|Pomodoro/i }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole('button', { name: 'Strict lockdown' }),
    ).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /lock$/ })).toBeInTheDocument();
  });

  it('creates an empty block, and duplicates one; a built-in cannot be deleted', async () => {
    const { core, user } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('button', { name: 'New block' }));
    // A new block opens its editor, and starts empty and Light.
    const dialog = await screen.findByRole('dialog', {
      name: /What does 'New block' block/,
    });
    expect(within(dialog).getByText(/No websites blocked yet/)).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole('button', { name: 'Close without saving' }),
    );
    const list = await core.request('profiles.list', undefined);
    expect(list.length).toBe(5);
    expect(list[4]?.policy.lockdown).toBe('light');
    expect(list[4]?.policy.websites.urlRules).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Duplicate Study' }));
    await waitFor(async () =>
      expect((await core.request('profiles.list', undefined)).length).toBe(6),
    );
    expect(screen.queryByRole('button', { name: 'Delete Study' })).toBeNull();
    await expect(
      core.request('profiles.delete', { id: 'builtin-study' }),
    ).rejects.toMatchObject({ code: 'E_BUILTIN_PROFILE' });
  });

  it('renames a block in place', async () => {
    const { core, user } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(await screen.findByRole('button', { name: 'Rename Study' }));
    const field = screen.getByLabelText('Block name');
    await user.clear(field);
    await user.type(field, 'Exams{Enter}');
    await waitFor(async () =>
      expect((await core.request('profiles.list', undefined))[0]?.name).toBe('Exams'),
    );
  });

  it('round-trips a block through export and import', async () => {
    const { core } = await renderApp();
    const { contents } = await core.request('profiles.export', { id: 'builtin-study' });
    const { profile } = await core.request('profiles.import', { contents });
    expect(profile.policy).toEqual(
      (await core.request('profiles.list', undefined))[0]?.policy,
    );
    expect(profile.id).not.toBe('builtin-study');
    expect(profile.name).not.toBe('Study');
    expect(profile.builtIn).toBe(false);
  });

  it('refuses a file that is not a block', async () => {
    const { core } = await renderApp();
    await expect(
      core.request('profiles.import', { contents: '{"kind":"something.else"}' }),
    ).rejects.toMatchObject({ code: 'E_BAD_PROFILE_FILE' });
  });
});

describe('the block editor', () => {
  it('has Cold Turkey’s list tabs, plus App Exceptions and YouTube', async () => {
    const { user } = await renderApp();
    const dialog = await openEditor(user);
    const tabs = within(dialog)
      .getAllByRole('tab')
      .map((t) => t.textContent);
    expect(tabs).toEqual([
      'Websites',
      'Website Exceptions',
      'Apps',
      'App Exceptions',
      'YouTube',
    ]);
  });

  it('adds an exception, and only Save sends it to the service', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Website Exceptions');
    await user.type(within(dialog).getByLabelText('Website exceptions'), 'wikipedia.org');
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    expect(
      within(dialog).getByRole('option', { name: 'wikipedia.org' }),
    ).toBeInTheDocument();
    // Not saved yet — Cold Turkey edits a copy until Save.
    expect((await policyOf(core))?.websites.allow).not.toContain('wikipedia.org');
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core))?.websites.allow).toContain('wikipedia.org'),
    );
  });

  it('throws the copy away on Close without saving', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Website Exceptions');
    await user.type(within(dialog).getByLabelText('Website exceptions'), 'wikipedia.org');
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Close without saving' }),
    );
    expect((await policyOf(core))?.websites.allow).not.toContain('wikipedia.org');
  });

  it('folds a duplicate rather than listing it twice', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Website Exceptions');
    const field = within(dialog).getByLabelText('Website exceptions');
    for (const entry of ['GitHub.com', 'github.com']) {
      await user.type(field, entry);
      await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    }
    expect(within(dialog).getAllByRole('option', { name: 'github.com' })).toHaveLength(1);
    await user.click(
      within(dialog).getByRole('button', { name: 'Close without saving' }),
    );
    const matches = ((await policyOf(core))?.websites.allow ?? []).filter(
      (d) => d.toLowerCase() === 'github.com',
    );
    expect(matches).toHaveLength(1);
  });

  it('removes the selected entries', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Website Exceptions');
    await user.click(within(dialog).getByRole('option', { name: 'github.com' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove selected' }));
    expect(within(dialog).queryByRole('option', { name: 'github.com' })).toBeNull();
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core))?.websites.allow).not.toContain('github.com'),
    );
  });

  it('reads Cold Turkey’s grammar: a site, a page, a word', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Light Focus');
    const field = within(dialog).getByLabelText('Blocked websites');
    for (const entry of [
      'https://www.reddit.com',
      'news.ycombinator.com/item*',
      '*casino*',
    ]) {
      await user.type(field, entry);
      await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    }
    await save(user, dialog);
    await waitFor(async () => {
      const w = (await policyOf(core, 3))?.websites;
      expect(w?.deny).toContain('reddit.com');
      expect(w?.urlRules).toEqual([
        { pattern: 'news.ycombinator.com/item*', action: 'deny' },
        { pattern: 'keyword:casino', action: 'deny' },
      ]);
    });
  });

  it('blocks a search phrase and allows a page exception, both reaching the core', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user);
    await importMenu(user, dialog, /All searches containing/);
    await user.type(
      within(dialog).getByLabelText('Block searches containing'),
      'poker tips{Enter}',
    );

    await user.click(within(dialog).getByRole('tab', { name: 'Website Exceptions' }));
    await user.type(
      within(dialog).getByLabelText('Website exceptions'),
      'https://reddit.com/r/study/*',
    );
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    await save(user, dialog);

    await waitFor(async () =>
      expect((await policyOf(core))?.websites.urlRules).toEqual([
        { pattern: '*.*/*q=*poker*tips*', action: 'deny' },
        { pattern: 'reddit.com/r/study/*', action: 'allow' },
      ]),
    );
  });

  it('turns all adult websites on across both layers, and off again', async () => {
    const { core, user } = await renderApp();
    let dialog = await openEditor(user, 'Light Focus');
    await importMenu(user, dialog, 'All adult websites');
    await save(user, dialog);
    await waitFor(async () => {
      const w = (await policyOf(core, 3))?.websites;
      expect(w?.denyCategories).toContain('adult');
      expect(w?.urlRules).toContainEqual({ pattern: '*.xxx', action: 'deny' });
    });

    dialog = await openEditor(user, 'Light Focus');
    await user.click(within(dialog).getByRole('option', { name: '*.xxx' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove selected' }));
    await user.click(within(dialog).getByRole('option', { name: 'category: adult' }));
    await user.click(within(dialog).getByRole('button', { name: 'Remove selected' }));
    await save(user, dialog);
    await waitFor(async () => {
      const w = (await policyOf(core, 3))?.websites;
      expect(w?.denyCategories).not.toContain('adult');
      expect(w?.urlRules).toEqual([]);
    });
  });

  it('warns at Light when Windows will block an exception’s whole site first', async () => {
    // Light Focus blocks the social-media category, which includes reddit.com.
    const { user } = await renderApp();
    let dialog = await openEditor(user, 'Light Focus', 'Website Exceptions');
    await user.type(
      within(dialog).getByLabelText('Website exceptions'),
      'reddit.com/r/study/*',
    );
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    expect(await within(dialog).findByText(/can’t open at Light/)).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole('button', { name: 'Close without saving' }),
    );

    // The same exception on a Strict block is handed to the extension instead.
    dialog = await openEditor(user, 'Study', 'Website Exceptions');
    await user.type(
      within(dialog).getByLabelText('Website exceptions'),
      'reddit.com/r/study/*',
    );
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    expect(within(dialog).queryByText(/can’t open/)).toBeNull();
  });

  it('can remove the entire internet even at Strict', async () => {
    // *.* is always the user's own choice, never pinned by the lockdown level.
    const { user } = await renderApp();
    const dialog = await openEditor(user);
    await user.click(within(dialog).getByRole('option', { name: '*.*' }));
    const remove = within(dialog).getByRole('button', { name: 'Remove selected' });
    expect(remove).toBeEnabled();
    await user.click(remove);
    expect(within(dialog).queryByRole('option', { name: '*.*' })).toBeNull();
  });

  it('imports a plain-text list into Websites, and says what it skipped', async () => {
    const { core, user } = await renderApp();
    const dialog = await openEditor(user, 'Light Focus');
    const list = [
      'distraction-one.example',
      'https://www.distraction-two.example/watch?v=1',
      'not a domain',
    ].join('\n');
    fireEvent.change(within(dialog).getByLabelText('Import from a file'), {
      target: { files: [textFile('list.txt', list)] },
    });
    expect(
      await within(dialog).findByText(/Added 2 sites from the file\. 1 skipped/),
    ).toBeInTheDocument();
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core, 3))?.websites.deny).toEqual([
        'distraction-one.example',
        'distraction-two.example',
      ]),
    );
  });

  it('offers the dating, proxies and search-engine categories', async () => {
    const { user } = await renderApp();
    const dialog = await openEditor(user);
    await importMenu(user, dialog, /Website categories/);
    for (const name of ['search engines', 'dating', 'proxies']) {
      expect(within(dialog).getByRole('checkbox', { name })).toBeInTheDocument();
    }
  });

  it('copies another block’s sites in without removing any of its own', async () => {
    const { user, core } = await renderApp();
    const before = await policyOf(core, 0);
    const source = (await core.request('profiles.list', undefined))[3];
    if (before === undefined || source === undefined) throw new Error('fixtures missing');

    const dialog = await openEditor(user);
    await importMenu(user, dialog, /Sites from another block/);
    await user.click(within(dialog).getByRole('button', { name: source.name }));
    expect(await within(dialog).findByText(/Nothing was removed/)).toBeInTheDocument();
    await save(user, dialog);

    await waitFor(async () => {
      const after = await policyOf(core, 0);
      for (const c of source.policy.websites.denyCategories) {
        expect(after?.websites.denyCategories).toContain(c);
      }
      for (const d of before.websites.allow) expect(after?.websites.allow).toContain(d);
    });
  });

  it('hides the YouTube lists when filtering is off', async () => {
    const { user } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'YouTube');
    expect(within(dialog).getByText('CHANNELS')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('switch', { name: /Filter YouTube/ }));
    expect(within(dialog).queryByText('CHANNELS')).toBeNull();
  });

  it('is read-only during a session', async () => {
    const { user } = await renderApp({ startLocked: true });
    const dialog = await openEditor(user, 'Study', 'Website Exceptions');
    expect(within(dialog).queryByRole('button', { name: /^Add$/ })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Remove selected' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(
      within(dialog).getByRole('option', { name: 'github.com' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/A session is running/)).toBeInTheDocument();
  });
});

describe('application lists (Cold Turkey parity, batch 5)', () => {
  it('switches a blocked app from force-close to minimise, and saves it', async () => {
    const { user, core } = await renderApp();
    expect((await policyOf(core))?.apps.blockAction).toBe('force-close');
    const dialog = await openEditor(user, 'Study', 'Apps');
    await user.selectOptions(
      within(dialog).getByLabelText('Action to take when blocking apps'),
      'minimize',
    );
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core))?.apps.blockAction).toBe('minimize'),
    );
  });

  it('blocks a window by its title, and refuses a pattern that would match everything', async () => {
    const { user, core } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Apps');
    await user.selectOptions(within(dialog).getByLabelText('What to add'), 'title');
    const field = within(dialog).getByLabelText('Blocked apps');
    await user.type(field, '*YouTube*');
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    await user.type(field, '*');
    await user.click(within(dialog).getByRole('button', { name: /^Add$/ }));
    expect(within(dialog).getByText(/would match every window/)).toBeInTheDocument();
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core))?.apps.windowTitles).toEqual(['*YouTube*']),
    );
  });

  it('blocks the Microsoft Store as an app in one click', async () => {
    const { user, core } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Apps');
    await importMenu(user, dialog, 'The Microsoft Store');
    await save(user, dialog);
    await waitFor(async () => {
      const a = (await policyOf(core))?.apps;
      expect(a?.deny).toContain('WinStore.App.exe');
      expect(a?.windowTitles).toContain('*Microsoft Store*');
    });
  });

  it('imports a list of blocked apps from a .txt file', async () => {
    const { user, core } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'Apps');
    const list = ['discord.exe', 'C:\\Games\\', 'not an app'].join('\n');
    fireEvent.change(within(dialog).getByLabelText('Import from a file'), {
      target: { files: [textFile('apps.txt', list)] },
    });
    expect(
      await within(dialog).findByText(/Added 2 apps.*1 skipped/),
    ).toBeInTheDocument();
    await save(user, dialog);
    await waitFor(async () =>
      expect((await policyOf(core))?.apps.deny).toEqual(['discord.exe', 'C:\\Games\\']),
    );
  });

  it('offers browsers by name in App Exceptions', async () => {
    const { user, core } = await renderApp();
    const dialog = await openEditor(user, 'Study', 'App Exceptions');
    await importMenu(user, dialog, /Apps from a list/);
    await user.click(within(dialog).getByRole('button', { name: 'Brave' }));
    await user.click(within(dialog).getByRole('button', { name: 'Google Chrome' }));
    await save(user, dialog);
    await waitFor(async () => {
      const allow = (await policyOf(core))?.apps.allow;
      expect(allow).toContain('brave.exe');
      expect(allow).not.toContain('chrome.exe');
    });
  });

  it('is read-only during a session', async () => {
    const { user } = await renderApp({ startLocked: true });
    const dialog = await openEditor(user, 'Study', 'Apps');
    expect(within(dialog).queryByRole('button', { name: /^Import/ })).toBeNull();
    expect(
      within(dialog).getByLabelText('Action to take when blocking apps'),
    ).toBeDisabled();
  });
});

describe('the breaks dialog', () => {
  const openBreaks = async (opts: Parameters<typeof renderApp>[0] = {}) => {
    const r = await renderApp(opts);
    await nav(r.user, 'Blocks');
    await screen.findByRole('heading', { name: /Website & App Blocks/i });
    await r.user.click(within(rowOf('Study')).getByRole('button', { name: /breaks/i }));
    const dialog = await screen.findByRole('dialog', { name: "Breaks for 'Study'" });
    return { ...r, dialog };
  };

  it('switches to Pomodoro, edits it, gates it and turns on relief', async () => {
    const { core, user, dialog } = await openBreaks();
    const type = within(dialog).getByRole('group', { name: 'Break type' });
    await user.click(within(type).getByRole('button', { name: 'Pomodoro' }));
    fireEvent.change(within(dialog).getByLabelText('Work period'), {
      target: { value: '50' },
    });
    const gate = within(dialog).getByRole('group', { name: 'Break start gate' });
    await user.click(within(gate).getByRole('button', { name: 'Retype text' }));
    await user.click(
      within(dialog).getByRole('checkbox', {
        name: /Unblock websites and apps during a break/,
      }),
    );
    await save(user, dialog);
    await waitFor(async () => {
      const b = (await policyOf(core))?.breaks;
      expect(b?.spec).toEqual({
        kind: 'pomodoro',
        workMs: 50 * 60_000,
        breakMs: 5 * 60_000,
        longBreakMs: 15 * 60_000,
        cyclesBeforeLongBreak: 4,
      });
      expect(b?.gate).toEqual({ kind: 'randomText', length: 16 });
      expect(b?.relief).toBe('full');
    });
    expect(
      within(rowOf('Study')).getByRole('button', { name: 'Pomodoro breaks' }),
    ).toBeInTheDocument();
  });

  it('is read-only during a session', async () => {
    const { dialog } = await openBreaks({ startLocked: true });
    const type = within(dialog).getByRole('group', { name: 'Break type' });
    for (const b of within(type).getAllByRole('button')) expect(b).toBeDisabled();
  });
});

describe('the strictness dialog', () => {
  it('forces the allowlist on when the level requires it', async () => {
    const { core, user } = await renderApp();
    await nav(user, 'Blocks');
    await user.click(
      within(rowOf('Study')).getByRole('button', { name: 'Strict lockdown' }),
    );
    const dialog = await screen.findByRole('dialog', { name: "How strict is 'Study'?" });
    await user.click(within(dialog).getByRole('radio', { name: /^Light/ }));
    await user.click(within(dialog).getByRole('radio', { name: /^Maximum/ }));
    await save(user, dialog);
    await waitFor(async () => {
      const p = await policyOf(core);
      expect(p?.lockdown).toBe('maximum');
      expect(p?.websites.defaultAction).toBe('block');
    });
  });
});

describe('the lock dialog (Cold Turkey parity, batch 5)', () => {
  const openLock = async (opts: Parameters<typeof renderApp>[0] = {}) => {
    const r = await renderApp(opts);
    await nav(r.user, 'Blocks');
    await screen.findByRole('heading', { name: /Website & App Blocks/i });
    await r.user.click(
      within(rowOf('Study')).getByRole('button', { name: /lock$|Locked/ }),
    );
    const dialog = await screen.findByRole('dialog', { name: "Lock 'Study'" });
    return { ...r, dialog };
  };
  const lockType = (dialog: HTMLElement) =>
    within(dialog).getByRole('group', { name: 'Lock type' });

  it('defaults to the stop code, and always promises the 48-hour reset', async () => {
    const { core, dialog } = await openLock();
    expect((await policyOf(core))?.lock.kind).toBe('password');
    expect(within(dialog).getByText(/48-hour reset/)).toBeInTheDocument();
  });

  it('switches to a timer lock, which no code can end early', async () => {
    const { user, core, dialog } = await openLock();
    await user.click(within(lockType(dialog)).getByRole('button', { name: 'Timer' }));
    await save(user, dialog);
    await waitFor(async () => expect((await policyOf(core))?.lock.kind).toBe('timer'));
    expect(
      within(rowOf('Study')).getByRole('button', { name: /Timer lock/ }),
    ).toBeInTheDocument();
  });

  it('sets a delay lock with a five-minute cooling-off wait', async () => {
    const { user, core, dialog } = await openLock();
    await user.click(within(lockType(dialog)).getByRole('button', { name: 'Delay' }));
    await save(user, dialog);
    await waitFor(async () => {
      const lock = (await policyOf(core))?.lock;
      expect(lock?.kind).toBe('delay');
      if (lock?.kind === 'delay') expect(lock.delayMs).toBe(5 * 60_000);
    });
  });

  it('sets a time-window lock from the day picker', async () => {
    const { user, core, dialog } = await openLock();
    await user.click(
      within(lockType(dialog)).getByRole('button', { name: 'Time window' }),
    );
    const days = await within(dialog).findByRole('group', { name: 'Days of the week' });
    await user.click(within(days).getByRole('button', { name: 'Mon' }));
    await save(user, dialog);
    await waitFor(async () => {
      const lock = (await policyOf(core))?.lock;
      expect(lock?.kind).toBe('timeRange');
      if (lock?.kind === 'timeRange') expect(lock.daysOfWeek).not.toContain(1);
    });
  });

  it('sets a protected-block lock with a lead time (default a full day)', async () => {
    const { user, core, dialog } = await openLock();
    await user.click(
      within(lockType(dialog)).getByRole('button', { name: 'Protected block' }),
    );
    await within(dialog).findByLabelText('Lock this long before the block');
    await save(user, dialog);
    await waitFor(async () => {
      const lock = (await policyOf(core))?.lock;
      expect(lock?.kind).toBe('schedule');
      if (lock?.kind === 'schedule') expect(lock.leadMs).toBe(24 * 60 * 60_000);
    });
  });

  it('is read-only during a session', async () => {
    const { dialog } = await openLock({ startLocked: true });
    for (const b of within(lockType(dialog)).getAllByRole('button')) {
      expect(b).toBeDisabled();
    }
  });
});

describe('the YouTube filter while a block runs', () => {
  it('says nothing while the filter is running', async () => {
    await renderApp({ startLocked: true });
    expect(screen.queryByText(/filter is not running/)).toBeNull();
  });

  it('says so plainly when the extension has been switched off', async () => {
    const { core } = await renderApp({ startLocked: true });
    act(() => core.setFilterRunning(false));
    expect(await screen.findByText(/blocked entirely/)).toBeInTheDocument();
    expect(screen.getByText(/Turning the Cloak extension back on/)).toBeInTheDocument();
  });
});

describe('focus session', () => {
  const open = async (): Promise<Awaited<ReturnType<typeof renderApp>>> => {
    window.localStorage.removeItem('cloak.focus');
    const r = await renderApp();
    await r.user.click(screen.getByRole('button', { name: 'Focus session' }));
    return r;
  };
  afterEach(() => {
    window.localStorage.removeItem('cloak.focus');
  });

  it('starts at "Get ready to focus" with a 30 minute length', async () => {
    await open();
    expect(screen.getByText('Get ready to focus')).toBeInTheDocument();
    expect(screen.getByLabelText<HTMLInputElement>('Minutes').value).toBe('30');
  });

  it('steps the length with the arrows and keeps it in range', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'More minutes' }));
    expect(screen.getByLabelText<HTMLInputElement>('Minutes').value).toBe('45');
    for (let i = 0; i < 10; i++) {
      await user.click(screen.getByRole('button', { name: 'Fewer minutes' }));
    }
    expect(screen.getByLabelText<HTMLInputElement>('Minutes').value).toBe('5');
    expect(screen.getByRole('button', { name: 'Fewer minutes' })).toBeDisabled();
  });

  it('runs, pauses, resumes and resets, and never locks anything', async () => {
    const { core, user } = await open();
    await user.click(screen.getByRole('button', { name: /Start focus session/ }));
    expect(screen.getByRole('img', { name: /30 min left/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(core.state().sessionState).not.toBe('locked');

    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByText('Paused')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByText('Get ready to focus')).toBeInTheDocument();
    expect(core.state().sessionState).not.toBe('locked');
  });

  it('hides the time behind the plant from the menu', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: /Start focus session/ }));
    expect(screen.getByText('min')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More options' }));
    const box = screen.getByRole('checkbox', { name: 'Show time remaining' });
    expect(box).toBeChecked();
    await user.click(box);
    expect(screen.queryByText('min')).not.toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem('cloak.focus') ?? '{}')).toMatchObject({
      showTime: false,
    });
  });

  it('shows yesterday, the goal, the streak and today from what was focused', async () => {
    const day = (offset: number): string => {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      const p = (n: number): string => String(n).padStart(2, '0');
      return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    window.localStorage.setItem(
      'cloak.focus',
      JSON.stringify({
        goalHours: 1,
        daily: { [day(-1)]: 3_600_000, [day(-2)]: 4_000_000, [day(0)]: 24 * 60_000 },
      }),
    );
    const { user } = await renderApp();
    await user.click(screen.getByRole('button', { name: 'Focus session' }));
    const card = screen.getByRole('region', { name: 'Daily progress' });
    expect(within(card).getByText('Completed: 24 minutes')).toBeInTheDocument();
    expect(within(card).getByText('60')).toBeInTheDocument(); // yesterday
    expect(within(card).getByText('2')).toBeInTheDocument(); // streak
    await user.click(within(card).getByRole('button', { name: 'Edit daily goal' }));
    await user.selectOptions(within(card).getByRole('combobox'), '3');
    expect(within(card).getByText('hours')).toBeInTheDocument();
  });

  it('opens the chosen music service outside Cloak', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user } = await open();
    const card = screen.getByRole('region', { name: 'Music' });
    await user.click(within(card).getByRole('button', { name: 'Open Spotify' }));
    expect(opened).toHaveBeenLastCalledWith('spotify:', '_blank', 'noopener');
    await user.click(within(card).getByRole('radio', { name: 'YouTube Music' }));
    await user.click(within(card).getByRole('button', { name: 'Open YouTube Music' }));
    expect(opened).toHaveBeenLastCalledWith(
      'https://music.youtube.com/',
      '_blank',
      'noopener',
    );
    opened.mockRestore();
  });

  it('adds, ticks off and removes tasks', async () => {
    const { user } = await open();
    expect(screen.getByText('Stay on track')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: /Add a task/ })[0]!);
    await user.type(screen.getByLabelText('New task'), 'Read chapter 4{Enter}');
    const task = screen.getByRole('checkbox', { name: 'Read chapter 4' });
    await user.click(task);
    expect(task).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Delete Read chapter 4' }));
    expect(screen.getByText('Stay on track')).toBeInTheDocument();
  });
});
