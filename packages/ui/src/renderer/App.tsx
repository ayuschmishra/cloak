import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import type {
  BlockedAttempt,
  CoreEvent,
  CoreState,
  Profile,
  ScheduleRule,
  HistoryEntry,
  StopCodeKind,
  WeeklyStats,
} from '@cloak/shared';
import { DEFAULT_LOCK } from '@cloak/shared';
import { Sidebar, type ScreenId } from './components/Sidebar.js';
import { FocusSession } from './screens/FocusSession.js';
import { Icon, type IconName } from './components/Icon.js';
import { Card } from './components/primitives.js';
import { Overview } from './screens/Overview.js';
import { Blocks } from './screens/Blocks.js';
import { MasterReset } from './screens/MasterReset.js';
import { Settings, type SettingsTab } from './screens/Settings.js';
import {
  loadPreferences,
  resolveTheme,
  savePreferences,
  setActivePreferences,
  type Preferences,
} from './core/preferences.js';
import { StopSession } from './screens/StopSession.js';
import { Stats, type StatsTab } from './screens/Stats.js';
import { Failed } from './screens/Failed.js';
import type { ConnectionStatus } from './core/BridgeCore.js';
import type { CoreClient } from './core/CoreClient.js';
import { clockDuration } from './core/format.js';
import { dashboardHints, extensionStatus } from './core/hints.js';
import { chooseShell, type ShellClient } from './core/shell.js';
import type { AppSettingsPatch, ShellState } from '../shell/app-settings.js';

/** The tabs along the top of each screen, as in Cold Turkey. */
const STATS_TABS: readonly {
  value: StatsTab;
  label: string;
  icon: 'shield' | 'globe' | 'window';
}[] = [
  { value: 'blocks', label: 'Block Statistics', icon: 'shield' },
  { value: 'websites', label: 'Website Statistics', icon: 'globe' },
  { value: 'apps', label: 'App Statistics', icon: 'window' },
];
const SETTINGS_TABS: readonly {
  value: SettingsTab;
  label: string;
  icon: 'settings' | 'alarm' | 'lock' | 'alert';
}[] = [
  { value: 'preferences', label: 'Preferences', icon: 'settings' },
  { value: 'notifications', label: 'Notifications', icon: 'alarm' },
  { value: 'recovery', label: 'Recovery', icon: 'alert' },
];

const newId = (): string =>
  `profile-${String(Math.round(Math.random() * 1e9)).padStart(9, '0')}`;

/**
 * Said once, however the reset ends — by the last second or by the button.
 *
 * The stop code being gone is the half a user will not guess. They asked for a
 * way out of a session, got it, and the next session will refuse to start until
 * they set a new code; being told that now rather than then is the difference
 * between an explained step and an apparent bug.
 */
const RESET_FINISHED =
  'The 48-hour reset finished. Nothing is being enforced, and the stop code ' +
  'has been cleared — set a new one before your next session.';

export function App({
  core,
  shell: shellProp,
}: {
  core: CoreClient;
  /** The app's own settings. Defaults to the preload bridge, or memory in the preview. */
  shell?: ShellClient;
}): JSX.Element {
  const shell = useMemo(() => shellProp ?? chooseShell(), [shellProp]);
  const [shellState, setShellState] = useState<ShellState | null>(null);
  useEffect(() => {
    let cancelled = false;
    void shell
      .get()
      .then((s) => {
        if (!cancelled) setShellState(s);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [shell]);
  const [screen, setScreen] = useState<ScreenId>('dashboard');
  const [state, setState] = useState<CoreState | null>(null);
  /** A block the user just started, shown as on until the service answers. */
  const [startingId, setStartingId] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [blocked, setBlocked] = useState<readonly BlockedAttempt[]>([]);
  const [history, setHistory] = useState<readonly HistoryEntry[]>([]);
  const [schedules, setSchedules] = useState<readonly ScheduleRule[]>([]);
  const [stats, setStats] = useState<WeeklyStats | null>(null);
  const [prefs, setPrefs] = useState<Preferences>(() => {
    const p = loadPreferences();
    setActivePreferences(p);
    return p;
  });
  /** The first day the weekly totals were last asked for — see the effect that refetches them. */
  const firstDayRef = useRef(prefs.firstDayOfWeek);
  const [systemDark, setSystemDark] = useState(
    () => globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  );
  const theme = resolveTheme(prefs.theme, systemDark);
  const changePrefs = (next: Preferences): void => {
    setActivePreferences(next);
    savePreferences(next);
    setPrefs(next);
  };

  /**
   * Shown optimistically, then replaced by what the main process kept: it
   * re-validates the patch, and registering the sign-in task can fail.
   */
  const changeShell = (patch: AppSettingsPatch): void => {
    void shell
      .set(patch)
      .then(setShellState)
      .catch((err: unknown) => {
        setToast(err instanceof Error ? err.message : 'Could not change that setting.');
        void shell.get().then(setShellState);
      });
  };

  // Notifications are worded by the main process, which cannot read this
  // window's storage, so it is told the 12/24-hour choice whenever the two
  // differ — on first load, and after every change in Settings.
  useEffect(() => {
    if (shellState === null || shellState.settings.use24Hour === prefs.use24Hour) return;
    void shell
      .set({ use24Hour: prefs.use24Hour })
      .then(setShellState)
      .catch(() => undefined);
  }, [shell, shellState, prefs.use24Hour]);

  useEffect(() => {
    const mq = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
    if (mq === undefined) return;
    const on = (e: MediaQueryListEvent): void => setSystemDark(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [resetOpen, setResetOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [statsTab, setStatsTab] = useState<StatsTab>('blocks');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('preferences');
  const [toast, setToast] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [quickStartMinutes, setQuickStartMinutes] = useState<number | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>({
    state: 'connected',
    detail: null,
  });

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  /**
   * The first load, and every reload after the service comes back.
   *
   * `reloadKey` is bumped when the connection is re-established, because a
   * window that was open while the service restarted holds a snapshot of a world
   * that has since moved on. Rejections are caught and shown: before this, a
   * failed load left an unhandled promise and the app sat on "Connecting to the
   * Cloak service…" for ever, which is what it did in every packaged build,
   * because there was no service to load from.
   */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [s, p, b, h, sc, st] = await Promise.all([
          core.request('state.get', undefined),
          core.request('profiles.list', undefined),
          core.request('blocked.recent', {}),
          core.request('history.list', {}),
          core.request('schedules.list', undefined),
          core.request('stats.weekly', {
            weekStartWallClock: 0,
            firstDayOfWeek: firstDayRef.current,
          }),
        ]);
        if (cancelled) return;
        setState(s);
        setProfiles(p);
        setBlocked(b);
        setHistory(h);
        setSchedules(sc);
        setStats(st);
        setLoadError(null);
      } catch (err) {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [core, reloadKey]);

  /*
   * The week again whenever its first day changes. A Sunday-first week is a
   * different seven days, not the same ones relabelled, so only the service
   * can answer it. The initial load above already asked with the current day.
   */
  const firstDay = prefs.firstDayOfWeek;
  useEffect(() => {
    if (firstDayRef.current === firstDay) return;
    firstDayRef.current = firstDay;
    void core
      .request('stats.weekly', { weekStartWallClock: 0, firstDayOfWeek: firstDay })
      .then(setStats)
      .catch(() => undefined);
  }, [core, firstDay]);

  /**
   * Follows the link to the service.
   *
   * Only present on the real bridge; `FakeCore` has no connection to lose, so
   * the preview keeps behaving exactly as it did.
   */
  useEffect(() => {
    const c = core as {
      onConnectionChange?: (fn: (s: ConnectionStatus) => void) => () => void;
    };
    if (typeof c.onConnectionChange !== 'function') return;
    return c.onConnectionChange((status) => {
      setConnection(status);
      // Reload rather than trust what is on screen: a session may have started,
      // ended or failed while the window had nothing to listen to.
      if (status.state === 'connected') setReloadKey((k) => k + 1);
    });
  }, [core]);

  /** The tray's quick-start, which lands here as a duration in minutes. */
  useEffect(() => {
    const c = core as { onQuickStart?: (fn: (m: number) => void) => () => void };
    if (typeof c.onQuickStart !== 'function') return;
    return c.onQuickStart((minutes) => {
      setQuickStartMinutes(minutes);
      setScreen('blocks');
    });
  }, [core]);

  useEffect(
    () =>
      core.subscribe((e: CoreEvent) => {
        if (e.type === 'state') setState(e.state);
        if (e.type === 'blocked') setBlocked((prev) => [e.attempt, ...prev].slice(0, 50));
      }),
    [core],
  );

  // One state, since 8.4 retired `unlocking`. The reset needs no session state
  // of its own, so there is nothing to add back beside it.
  const locked = state?.sessionState === 'locked';

  /**
   * A slow poll while idle.
   *
   * During a session the core pushes state every second, so nothing here is
   * needed. Idle it pushes nothing, and the schedule screen's "next fires at"
   * would drift further from the truth the longer the window stayed open.
   */
  useEffect(() => {
    if (locked === true) return undefined;
    const id = setInterval(() => {
      void core
        .request('state.get', undefined)
        .then(setState)
        .catch(() => {
          /* nothing to do; the next tick tries again */
        });
    }, 30_000);
    return () => clearInterval(id);
  }, [core, locked]);

  /**
   * Pulls the whole state back after a request that changed it.
   *
   * The service pushes `state` events for everything it does on its own, but a
   * request answered directly still needs the read model refreshed, and asking
   * for it is cheaper than trying to guess what changed locally.
   */
  const refresh = useCallback(() => {
    void core
      .request('state.get', undefined)
      .then(setState)
      .catch(() => {
        /* the next pushed event will bring us back into line */
      });
  }, [core]);

  const message = (err: unknown, fallback: string): string =>
    err instanceof Error && err.message !== '' ? err.message : fallback;

  const startBreak = useCallback(
    (durationMs: number) => {
      void core
        .request('break.start', { durationMs })
        .then(refresh)
        .catch((err: unknown) => setToast(message(err, 'Could not start a break.')));
    },
    [core, refresh],
  );

  const endBreak = useCallback(() => {
    void core
      .request('break.end', undefined)
      .then(refresh)
      .catch((err: unknown) => setToast(message(err, 'Could not end the break.')));
  }, [core, refresh]);

  /** Resolves with the message to show, or null when the session ended. */
  const submitStopCode = useCallback(
    async (code: string): Promise<string | null> => {
      try {
        await core.request('stop.submitCode', { code });
        setStopping(false);
        setScreen('dashboard');
        refresh();
        return null;
      } catch (err: unknown) {
        refresh();
        return message(err, 'That code was not accepted.');
      }
    },
    [core, refresh],
  );

  const setStopCode = useCallback(
    async (code: string, kind: StopCodeKind): Promise<string | null> => {
      try {
        await core.request('settings.setStopCode', { code, kind });
        refresh();
        return null;
      } catch (err: unknown) {
        return message(err, 'Could not save the stop code.');
      }
    },
    [core, refresh],
  );

  const clearStopCode = useCallback(
    async (code: string): Promise<string | null> => {
      try {
        await core.request('settings.clearStopCode', { code });
        refresh();
        return null;
      } catch (err: unknown) {
        return message(err, 'Could not remove the stop code.');
      }
    },
    [core, refresh],
  );

  // ── the 48-hour reset ────────────────────────────────────────────────────

  /*
   * Three one-line callbacks, which is the whole client side of the reset.
   *
   * Nothing here holds the countdown or decides anything about it (design rule
   * R8). The service owns it, credits it against the monotonic clock, and pushes
   * it in `state.reset` every tick; these just ask, and `refresh` picks up the
   * answer. A failure is shown and nothing else happens — in particular a failed
   * `reset.start` never leaves the modal believing a countdown is running.
   */
  /**
   * What the window has seen the countdown doing, for the effect below.
   *
   * A ref rather than state because nothing renders from it: it exists only to
   * tell one state transition apart from another, and re-rendering on a change
   * to it would be re-rendering for no visible reason.
   */
  const resetWatch = useRef({ wasRunning: false, askedFor: false });

  const startReset = useCallback(() => {
    void core
      .request('reset.start', undefined)
      .then(refresh)
      .catch((err: unknown) => setToast(message(err, 'Could not start the reset.')));
  }, [core, refresh]);

  const cancelReset = useCallback(() => {
    // Marked before the request goes out, not in the continuation: the service
    // pushes the new state as it answers, so the effect below can see the
    // countdown gone before this `.then` has run.
    resetWatch.current.askedFor = true;
    void core
      .request('reset.cancel', undefined)
      .then(() => {
        setResetOpen(false);
        refresh();
      })
      .catch((err: unknown) => {
        resetWatch.current.askedFor = false;
        setToast(message(err, 'Could not cancel the reset.'));
      });
  }, [core, refresh]);

  const completeReset = useCallback(() => {
    resetWatch.current.askedFor = true;
    void core
      .request('reset.complete', undefined)
      .then(() => {
        setResetOpen(false);
        setScreen('dashboard');
        setToast(RESET_FINISHED);
        refresh();
      })
      .catch((err: unknown) => {
        resetWatch.current.askedFor = false;
        setToast(message(err, 'Could not finish the reset.'));
      });
  }, [core, refresh]);

  /*
   * A countdown that reaches zero while the window is open.
   *
   * The service releases the machine itself at the end of the two days — it has
   * to, since nobody is required to be at the keyboard for the last second — so
   * this window never observes `complete` in that case. It sees `running`, and
   * then a tick later `not-started`, which is the same shape as never having
   * started at all. With nothing watching for that, an open modal quietly
   * reverts to "Forgotten your stop code?" and offers a fresh 48 hours as
   * though the two days just served had not happened. Of everything this screen
   * could say, that is the worst.
   *
   * `askedFor` is what keeps cancelling out of it: abandoning a wait looks
   * identical in state to finishing one, and congratulating a user on a reset
   * they just gave up on would be its own small betrayal.
   */
  const resetKind = state?.reset.kind;

  useEffect(() => {
    if (resetKind === undefined) return;
    const watch = resetWatch.current;
    if (resetKind !== 'not-started') {
      watch.wasRunning = true;
      return;
    }
    const finished = watch.wasRunning && !watch.askedFor;
    watch.wasRunning = false;
    watch.askedFor = false;
    if (!finished) return;
    setResetOpen(false);
    setScreen('dashboard');
    setToast(RESET_FINISHED);
  }, [resetKind]);

  // ── editing profiles and schedules ───────────────────────────────────────

  const refreshProfiles = useCallback(() => {
    void core
      .request('profiles.list', undefined)
      .then(setProfiles)
      .catch(() => {
        /* the list on screen stays as it was */
      });
  }, [core]);

  /**
   * Saves a block and pulls the list back.
   *
   * Shown at once, then replaced by what the service kept: it validates, so a
   * block that could not run is refused here and the list goes back to what the
   * service actually holds — the interface never shows a rule it rejected.
   */
  const saveProfile = useCallback(
    (profile: Profile) => {
      setProfiles((list) =>
        list.some((p) => p.id === profile.id)
          ? list.map((p) => (p.id === profile.id ? profile : p))
          : [...list, profile],
      );
      void core
        .request('profiles.save', { profile })
        .then(refreshProfiles)
        .catch((err: unknown) => {
          setToast(message(err, 'Could not save that block.'));
          refreshProfiles();
        });
    },
    [core, refreshProfiles],
  );

  const uniqueName = useCallback(
    (base: string): string => {
      const names = new Set(profiles.map((p) => p.name));
      if (!names.has(base)) return base;
      let n = 2;
      while (names.has(`${base} ${String(n)}`)) n++;
      return `${base} ${String(n)}`;
    },
    [profiles],
  );

  /**
   * A new block starts empty: Light, nothing blocked, YouTube filtering off.
   * Copying a built-in would hand the user a list they never chose.
   */
  const createProfile = useCallback((): string | null => {
    const base = profiles[0];
    if (base === undefined) return null;
    const { policy } = base;
    const profile: Profile = {
      ...base,
      id: newId(),
      name: uniqueName('New block'),
      description: '',
      builtIn: false,
      policy: {
        ...policy,
        lockdown: 'light',
        websites: {
          ...policy.websites,
          allow: [],
          deny: [],
          allowCategories: [],
          denyCategories: [],
          urlRules: [],
          defaultAction: 'allow',
        },
        apps: {
          ...policy.apps,
          allow: [],
          deny: [],
          windowTitles: [],
          defaultAction: 'allow',
        },
        youtube: {
          ...policy.youtube,
          enabled: false,
          allowedChannels: [],
          allowedPlaylists: [],
          allowedVideos: [],
        },
        breaks: { ...policy.breaks, enabled: false },
        lock: DEFAULT_LOCK,
      },
    };
    saveProfile(profile);
    return profile.id;
  }, [profiles, saveProfile, uniqueName]);

  const duplicateProfile = useCallback(
    (id: string) => {
      const source = profiles.find((p) => p.id === id);
      if (source === undefined) return;
      saveProfile({
        ...source,
        id: newId(),
        name: uniqueName(`${source.name} copy`),
        builtIn: false,
      });
    },
    [profiles, saveProfile, uniqueName],
  );

  const deleteProfile = useCallback(
    (id: string) => {
      void core
        .request('profiles.delete', { id })
        .then(refreshProfiles)
        .catch((err: unknown) => setToast(message(err, 'Could not delete that block.')));
    },
    [core, refreshProfiles],
  );

  /**
   * Hands the user a file.
   *
   * Built as a blob and clicked, because the renderer has no filesystem of its
   * own and the core is the only thing that knows what a block serialises to.
   */
  const exportProfileFile = useCallback(
    (id: string) => {
      void core
        .request('profiles.export', { id })
        .then(({ filename, contents }) => {
          const url = URL.createObjectURL(
            new Blob([contents], { type: 'application/json' }),
          );
          const link = document.createElement('a');
          link.href = url;
          link.download = filename;
          link.click();
          URL.revokeObjectURL(url);
        })
        .catch((err: unknown) => setToast(message(err, 'Could not export that block.')));
    },
    [core],
  );

  const importProfileFile = useCallback(
    (contents: string) => {
      void core
        .request('profiles.import', { contents })
        .then(refreshProfiles)
        .catch((err: unknown) => setToast(message(err, 'Could not import that file.')));
    },
    [core, refreshProfiles],
  );

  const saveSchedule = useCallback(
    (rule: ScheduleRule) => {
      void core
        .request('schedules.save', { rule })
        .then(() => core.request('schedules.list', undefined))
        .then(setSchedules)
        .catch((err: unknown) => setToast(message(err, 'Could not save that block.')));
    },
    [core],
  );

  const deleteSchedule = useCallback(
    (id: string) => {
      void core
        .request('schedules.delete', { id })
        .then(() => core.request('schedules.list', undefined))
        .then(setSchedules)
        .catch((err: unknown) => setToast(message(err, 'Could not delete that block.')));
    },
    [core],
  );

  const start = useCallback(
    (profileId: string, minutes: number, passcode: string | null) => {
      const policy = profiles.find((p) => p.id === profileId)?.policy;
      if (policy === undefined) return;
      setQuickStartMinutes(null);
      // The switch turns on the moment the user commits, not when every
      // enforcement layer has finished applying; it goes back off if the
      // start is refused.
      setStartingId(profileId);
      const kind: StopCodeKind =
        passcode !== null && /^\d+$/.test(passcode) ? 'pin' : 'passphrase';
      void (
        passcode === null
          ? Promise.resolve()
          : core
              .request('settings.setStopCode', { code: passcode, kind })
              .then(() => undefined)
      )
        .then(() =>
          core.request('session.start', {
            profileId,
            policy,
            origin: { kind: 'instant', durationMs: minutes * 60_000 },
          }),
        )
        .then(() => core.request('state.get', undefined))
        .then((s) => {
          setState(s);
          setScreen('dashboard');
        })
        .catch((err: unknown) => {
          setToast(err instanceof Error ? err.message : 'Could not start the block.');
        })
        .finally(() => setStartingId(null));
    },
    [core, profiles],
  );

  const hints = useMemo(
    () =>
      state === null
        ? []
        : dashboardHints({ state, schedules, profiles, enabled: prefs.hints }),
    [state, schedules, profiles, prefs.hints],
  );

  if (state === null || stats === null) {
    return (
      <Disconnected
        detail={loadError ?? connection.detail}
        // Still trying is a different situation from having given up, and the
        // two need different words: one asks for patience, the other asks the
        // user to do something.
        trying={connection.state !== 'unavailable' && loadError === null}
        onRetry={() => {
          setLoadError(null);
          setReloadKey((k) => k + 1);
        }}
      />
    );
  }

  /*
   * The failed state takes the whole window, before any of the shell is built.
   *
   * It is placed here, above the sidebar and the screen switch, because that is
   * the assertion: while the core is `failed` there is no navigation, no
   * dashboard and no editor, since every one of them would be describing a
   * machine whose real state Cloak cannot vouch for.
   */
  if (state.sessionState === 'failed') {
    /*
     * The reset modal is rendered here as well as at the bottom of the shell.
     *
     * Not a duplication that could be factored away: this branch returns before
     * the shell exists, so a single copy down there would have made the reset
     * button on the failed screen open nothing at all. The one state where the
     * user most needs the guaranteed exit is the one state whose screen bypasses
     * everything below.
     */
    return (
      <>
        <Failed
          state={state}
          onRecover={async () => {
            await core.request('session.recover', undefined);
          }}
          onMasterReset={() => setResetOpen(true)}
        />
        {resetOpen && (
          <MasterReset
            status={state.reset}
            profileName={null}
            remainingSessionMs={null}
            onStart={startReset}
            onCancel={cancelReset}
            onComplete={completeReset}
            onClose={() => setResetOpen(false)}
          />
        )}
      </>
    );
  }

  const tabs: readonly { value: string; label: string; icon: IconName }[] =
    screen === 'dashboard'
      ? [{ value: 'dashboard', label: 'Dashboard', icon: 'gauge' }]
      : screen === 'blocks'
        ? [{ value: 'blocks', label: 'Website & App Blocks', icon: 'shield' }]
        : screen === 'focus'
          ? [{ value: 'focus', label: 'Focus session', icon: 'clock' }]
          : screen === 'stats'
            ? STATS_TABS
            : SETTINGS_TABS;
  const activeTab =
    screen === 'stats' ? statsTab : screen === 'settings' ? settingsTab : screen;
  const pickTab = (v: string): void => {
    if (screen === 'stats') setStatsTab(v as StatsTab);
    if (screen === 'settings') setSettingsTab(v as SettingsTab);
  };
  const resetLabel =
    state.reset.kind === 'running'
      ? `running · ${clockDuration(state.reset.progress.remainingMs)} left`
      : state.reset.kind === 'complete'
        ? 'finished — ready to release'
        : null;

  return (
    <div className="app">
      <Sidebar
        current={screen}
        onNavigate={setScreen}
        locked={locked === true}
        extension={extensionStatus(state)}
        onExtension={() => setScreen('dashboard')}
        hints={hints}
        onHint={() => setScreen('dashboard')}
      />

      <div className="main">
        <header className="topbar" role="tablist" aria-label="Sections">
          {tabs.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              className="top-tab"
              aria-selected={activeTab === t.value}
              onClick={() => pickTab(t.value)}
            >
              <Icon name={t.icon} size={13} strokeWidth={2.1} />
              {t.label}
            </button>
          ))}
          <span className="topbar-spacer" />
          {locked === true && state.progress !== null && (
            <span className="top-status" title="A block is running">
              <Icon name="lock" size={12} strokeWidth={2.2} />
              <span className="countdown">
                {clockDuration(state.progress.remainingMs)}
              </span>
            </span>
          )}
        </header>

        <div className="main-scroll">
          {toast !== null && (
            <div className="banner amber ct-toast" role="status">
              <Icon name="alert" size={15} />
              <span>{toast}</span>
              <button
                type="button"
                className="btn sm ghost"
                style={{ marginLeft: 'auto' }}
                onClick={() => setToast(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {screen === 'dashboard' && (
            <Overview
              state={state}
              stats={stats}
              profiles={profiles}
              history={history}
              schedules={schedules}
              blocked={blocked}
              firstDayOfWeek={prefs.firstDayOfWeek}
              hints={hints}
              onDismissHint={(id) =>
                changePrefs({ ...prefs, hints: { ...prefs.hints, [id]: false } })
              }
              onHintAction={(h) => {
                if (h.action !== null) setScreen(h.action.screen);
              }}
              onOpenBlocks={() => setScreen('blocks')}
              onStopCode={() => setStopping(true)}
              onMasterReset={() => setResetOpen(true)}
              onStartBreak={startBreak}
              onEndBreak={endBreak}
            />
          )}

          {screen === 'blocks' && (
            <Blocks
              // Remounted per tray quick-start, so the start dialog opens with it.
              key={quickStartMinutes ?? 'blocks'}
              core={core}
              state={state}
              profiles={profiles}
              schedules={schedules}
              firstDayOfWeek={prefs.firstDayOfWeek}
              quickStartMinutes={quickStartMinutes}
              onSaveProfile={saveProfile}
              onCreate={createProfile}
              onDuplicate={duplicateProfile}
              onDelete={deleteProfile}
              onExport={exportProfileFile}
              onImport={importProfileFile}
              onStart={start}
              startingId={startingId}
              onStopRequest={() => setStopping(true)}
              onSaveSchedule={saveSchedule}
              onDeleteSchedule={deleteSchedule}
            />
          )}

          {screen === 'focus' && <FocusSession />}

          {screen === 'stats' && (
            <Stats
              tab={statsTab}
              core={core}
              profiles={profiles}
              nowWallClock={state.nowWallClock}
              firstDayOfWeek={prefs.firstDayOfWeek}
              sessionState={state.sessionState}
            />
          )}

          {screen === 'settings' && (
            <Settings
              tab={settingsTab}
              status={state.stopCode}
              locked={locked === true}
              onSet={setStopCode}
              onClear={clearStopCode}
              preferences={prefs}
              onPreferences={changePrefs}
              shell={shellState}
              onShellChange={changeShell}
              onMasterReset={() => setResetOpen(true)}
              resetLabel={resetLabel}
            />
          )}
        </div>
      </div>

      {stopping && state.snapshot !== null && state.progress !== null && (
        <StopSession
          status={state.stopCode}
          profileName={state.snapshot.profileName}
          remainingMs={state.progress.remainingMs}
          onSubmit={submitStopCode}
          onCancel={() => setStopping(false)}
          onUseMasterReset={() => {
            setStopping(false);
            setResetOpen(true);
          }}
        />
      )}

      {/*
       * Gated on nothing but the user having asked for it.
       *
       * The screen it replaced was gated on `state.snapshot !== null &&
       * state.progress !== null`, which was correct for it — an emergency unlock
       * with no session to unlock is meaningless. Carrying that condition over
       * would have been the subtlest possible way to break design rule R9: a
       * reset started before a session, or one still running after a session
       * ended, would have had no screen, and the countdown the user is waiting
       * two days for would simply have been invisible.
       */}
      {resetOpen && (
        <MasterReset
          status={state.reset}
          profileName={state.snapshot?.profileName ?? null}
          remainingSessionMs={state.progress?.remainingMs ?? null}
          onStart={startReset}
          onCancel={cancelReset}
          onComplete={completeReset}
          onClose={() => setResetOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * The window with no service behind it.
 *
 * Every packaged build of Cloak would have shown this, because the transport did
 * not exist — the app sat on "Connecting to the Cloak service…" with an
 * unhandled rejection behind it and no way to tell whether it was still trying.
 *
 * It says which of the two situations this is, because they need different
 * things from the user, and it never suggests that a session is or is not
 * running: with no service to ask, the honest answer is that the window does not
 * know.
 */
function Disconnected({
  detail,
  trying,
  onRetry,
}: {
  detail: string | null;
  trying: boolean;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div className="failed-screen">
      <div className="failed-inner" style={{ maxWidth: 560 }}>
        <div className="failed-head">
          <span className="failed-mark" aria-hidden="true">
            <Icon name={trying ? 'clock' : 'alert'} size={22} />
          </span>
          <div className="col" style={{ gap: 3 }}>
            <h1>
              {trying
                ? 'Connecting to the Cloak service…'
                : 'Cloak cannot reach its service'}
            </h1>
            <p className="dim" style={{ fontSize: 13 }}>
              {trying
                ? 'This usually takes a moment.'
                : 'The window is running, but the part of Cloak that holds sessions is not answering.'}
            </p>
          </div>
        </div>

        {!trying && (
          <Card>
            <p style={{ marginTop: 0, lineHeight: 1.65 }}>
              A session that was already running is <strong>unaffected</strong> — it lives
              in the service, not in this window. This window simply cannot see it at the
              moment.
            </p>
            {detail !== null && (
              <p className="dim mono" style={{ fontSize: 12, marginTop: 10 }}>
                {detail}
              </p>
            )}
            <button type="button" className="btn primary" onClick={onRetry}>
              Try again
            </button>
          </Card>
        )}
      </div>
    </div>
  );
}
