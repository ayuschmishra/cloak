import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  ipcMain,
  nativeImage,
  screen,
  shell,
} from 'electron';
import type {
  CoreEvent,
  CoreState,
  Profile,
  RequestName,
  ScheduleRule,
} from '@cloak/shared';
import { isEnforcing, signInTaskName } from '@cloak/shared';
import {
  START_IN_TRAY_FLAG,
  applyAppSettingsPatch,
  type AppSettings,
  type AppSettingsPatch,
  type ShellState,
} from '../shell/app-settings.js';
import { Notifier, type Notice } from './notices.js';
import { ServiceLink, coreEntryPoint, type ConnectionState } from './service.js';
import { SettingsFile } from './settings-file.js';
import {
  SHOW_REQUEST_FILE,
  otherInstanceRunning,
  showRequestPath,
} from './show-request.js';
import { SignInTask, type RunResult } from './sign-in-task.js';

/**
 * The Electron main process.
 *
 * Its job is narrow: show a window, run a tray menu, and relay requests to the
 * Cloak service. It holds no session state and makes no enforcement decisions —
 * design rule R8 means this process can be killed at any moment without
 * affecting a running session, so nothing important may live here.
 */

const isDev = !app.isPackaged;
let window: BrowserWindow | null = null;
let tray: Tray | null = null;

/**
 * The app mark, used for the window, the taskbar and the tray.
 * Resolved from the packaged resources directory so it works both in dev and
 * once electron-builder has laid the app out.
 */
const ICON_PATH = isDev
  ? join(import.meta.dirname, '../../resources/icon.png')
  : join(process.resourcesPath, 'icon.png');

function appIcon(): Electron.NativeImage {
  const img = nativeImage.createFromPath(ICON_PATH);
  return img.isEmpty() ? nativeImage.createEmpty() : img;
}

/**
 * Elevation, packaged builds on Windows only.
 *
 * The interface needs administrator rights for one reason: the IPC key lives
 * in `%ProgramData%\Cloak`, which the installer restricts to Administrators
 * and SYSTEM (`install/data-dir-acl.ts`).
 *
 * It must not get them from a `requireAdministrator` manifest. Chromium starts
 * its GPU and renderer processes from this same executable with a *reduced*
 * (sandbox) token, and Windows refuses to start an exe whose manifest demands
 * elevation from such a token: every child failed ("GPU process launch failed:
 * error_code=18", then "GPU process isn't usable. Goodbye.") and the window
 * never appeared. Found on 23 Sep 2026 and again on 19 Oct 2026 after the fix
 * was lost. The manifest is `asInvoker` (package.json) and the main process
 * re-launches itself elevated instead, forwarding its arguments (so
 * `--start-in-tray` survives); children of an elevated `asInvoker` process
 * start normally.
 *
 * Declining the UAC prompt simply leaves the app closed. The session is
 * unaffected either way (R8).
 */
function isElevated(): boolean {
  // `net session` succeeds only from an elevated token.
  return (
    spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status === 0
  );
}

/**
 * A double-click while Cloak is already open: ask the running copy to show its
 * window instead of prompting for elevation again (see show-request.ts).
 *
 * Returns true once the running copy has picked the request up. If nothing
 * picks it up within a few seconds the request is withdrawn and this launch
 * carries on as a normal first start.
 */
function handedToRunningInstance(): boolean {
  if (!otherInstanceRunning(process.execPath, process.pid)) return false;
  const request = showRequestPath(app.getPath('userData'));
  try {
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(request, 'show');
  } catch {
    return false;
  }
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let waited = 0; waited < 4000; waited += 100) {
    if (!existsSync(request)) return true;
    Atomics.wait(pause, 0, 0, 100);
  }
  try {
    unlinkSync(request);
  } catch {
    // Already gone: the running copy took it at the last moment.
    return true;
  }
  return false;
}

const needsElevation = !isDev && process.platform === 'win32' && !isElevated();
const handedOff =
  needsElevation &&
  !process.argv.includes(START_IN_TRAY_FLAG) &&
  handedToRunningInstance();
if (handedOff) app.exit(0);

const relaunchingElevated = needsElevation && !handedOff;
if (relaunchingElevated) {
  const quote = (v: string): string => `'${v.replace(/'/g, "''")}'`;
  const forwarded = process.argv.slice(1);
  const argList =
    forwarded.length > 0 ? ` -ArgumentList ${forwarded.map(quote).join(',')}` : '';
  // Wait for the prompt to be answered instead of exiting at once. Windows
  // only lets the UAC prompt come to the front for a process tied to the one
  // the user just started; when this launcher exited first, a double-click
  // from Explorer left the prompt hidden behind other windows (a flashing
  // taskbar shield) and Cloak looked like it never opened. Start-Process
  // returns as soon as the elevated copy has started, or the user said no.
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command',
      `Start-Process -FilePath ${quote(process.execPath)}${argList} -Verb RunAs`,
    ],
    { stdio: 'ignore', windowsHide: true, timeout: 5 * 60_000 },
  );
  app.exit(0);
}

// Only one Cloak window. A second instance focuses the first.
if (!needsElevation && !app.requestSingleInstanceLock()) {
  app.exit(0);
}

// Windows attributes a toast to an app by this id, and drops toasts from a
// process that has none. It matches electron-builder's `appId`, which is what
// the installed Start-menu shortcut carries.
if (process.platform === 'win32') app.setAppUserModelId('dev.cloak.app');

/**
 * The app's own settings — tray, startup, notifications. Read once at launch
 * and changed only through `cloak:shell:set`, so this copy is always current.
 */
const settingsFile = new SettingsFile(join(app.getPath('userData'), 'settings.json'));
let settings: AppSettings = settingsFile.load();

/**
 * Opened at sign-in, and asked to start in the tray.
 *
 * Both halves are checked: the flag says how Windows launched this, the
 * setting says whether that is still wanted — a task registered before the
 * user turned "start in the tray" off must not keep hiding the window.
 */
const startHidden = process.argv.includes(START_IN_TRAY_FLAG) && settings.startInTray;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 940,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0a0a0a',
    title: 'Cloak',
    icon: appIcon(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    if (!startHidden) win.show();
  });

  // Closing the window hides it, unless the user asked for closing to quit.
  // The session is unaffected either way — this is a convenience so the tray
  // icon stays useful, not a way of keeping control.
  win.on('close', (e) => {
    if (isQuitting) return;
    if (settings.closeToTray) {
      e.preventDefault();
      win.hide();
    } else {
      // Let it close; `window-all-closed` sees this and quits the interface.
      isQuitting = true;
    }
  });

  // External links open in the user's browser, never inside the app shell.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev && process.env['ELECTRON_RENDERER_URL'] !== undefined) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  }

  return win;
}

let isQuitting = false;

/**
 * The keep-on-top timer (Windows Clock's compact view).
 *
 * A small frameless window that floats above everything in the top-right corner
 * of the screen the main window is on. It loads the same renderer with `#mini`,
 * so it gets the same `cloak:event` broadcast and shows the same countdown. It
 * moves like any window by its title strip and holds no power of its own.
 */
let miniWindow: BrowserWindow | null = null;

function openMiniTimer(): void {
  if (miniWindow !== null && !miniWindow.isDestroyed()) {
    miniWindow.show();
    miniWindow.focus();
    return;
  }
  const W = 220;
  const H = 196;
  const anchor =
    window !== null && !window.isDestroyed() ? window.getBounds() : undefined;
  const display =
    anchor !== undefined ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const win = new BrowserWindow({
    width: W,
    height: H,
    x: area.x + area.width - W - 16,
    y: area.y + 16,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    backgroundColor: '#071a17',
    title: 'Focus session',
    icon: appIcon(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (miniWindow === win) miniWindow = null;
  });
  if (isDev && process.env['ELECTRON_RENDERER_URL'] !== undefined) {
    void win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#mini`);
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'), {
      hash: 'mini',
    });
  }
  miniWindow = win;
}

function closeMiniTimer(): void {
  if (miniWindow !== null && !miniWindow.isDestroyed()) miniWindow.close();
  miniWindow = null;
}

/**
 * The tray quick-start (blueprint §23).
 *
 * The target interaction is right-click → duration → profile → Start: three
 * clicks from anywhere to a locked machine.
 */
function createTray(): Tray {
  // 16px is what the Windows notification area actually draws.
  const t = new Tray(appIcon().resize({ width: 16, height: 16 }));
  t.on('double-click', bringForward);
  return t;
}

/**
 * Rebuilds the tray from whatever the service last said.
 *
 * The tray is the whole app while the window is closed, so it has to be honest
 * about three different situations that all look like "nothing is happening"
 * from the outside: no session, a session running, and no service to ask. The
 * third one used to be indistinguishable from the first, which would have told
 * a user their machine was unrestricted at exactly the moment nobody could say
 * whether it was.
 */
function refreshTray(): void {
  if (tray === null || tray.isDestroyed()) return;

  const locked = lastState?.sessionState === 'locked';
  const remaining = lastState?.progress?.remainingMs ?? null;
  const reset = lastState?.reset ?? null;

  const status =
    connection !== 'connected'
      ? 'Not connected to the Cloak service'
      : locked
        ? `${lastState?.snapshot?.profileName ?? 'Session'} — ${humanLeft(remaining)} left`
        : 'No session running';

  tray.setToolTip(`Cloak — ${status}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status, enabled: false },
      { type: 'separator' },
      {
        label: 'Start focus',
        // Disabled during a session rather than hidden: a control that vanishes
        // reads as a bug, and design rule R5 is a refusal the user should be
        // able to see. Starting one is refused by the service too — this is
        // only the interface agreeing with it.
        enabled: connection === 'connected' && !locked,
        submenu: [25, 45, 60, 120, 180].map((m) => ({
          label:
            m < 60
              ? `${String(m)} minutes`
              : `${String(m / 60)} hour${m > 60 ? 's' : ''}`,
          click: () => {
            window?.show();
            window?.webContents.send('cloak:quick-start', m);
          },
        })),
      },
      { type: 'separator' },
      /*
       * The reset, from the tray, while a countdown is running.
       *
       * Shown only then, and that asymmetry is deliberate. A permanent "start
       * the 48-hour reset" item two clicks from the notification area would put
       * the slow door within reach of an idle moment, which is not what it is
       * for — reaching it through the window costs nothing when you mean it.
       * What does need to be reachable from here is the answer to "is it still
       * counting?", because the tray is the whole application while the window
       * is closed, and a countdown you cannot see is one you cannot trust.
       */
      ...(reset !== null && reset.kind !== 'not-started'
        ? [
            {
              label:
                reset.kind === 'running'
                  ? `48-hour reset — ${humanLeft(reset.progress.remainingMs)} left`
                  : '48-hour reset — ready to finish',
              click: bringForward,
            },
            { type: 'separator' as const },
          ]
        : []),
      { label: 'Open Cloak', click: bringForward },
      {
        label: 'Close the Cloak window',
        // Named for what it does. "Quit" implied the session went with it, and
        // it does not: the service holds the session and keeps running.
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
      {
        label: locked ? 'Closing this leaves the session running' : '',
        enabled: false,
        visible: locked,
      },
    ]),
  );
}

function humanLeft(ms: number | null): string {
  if (ms === null || ms <= 0) return 'finishing';
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${String(minutes)}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${String(h)}h` : `${String(h)}h ${String(m)}m`;
}

/**
 * The link to the service, and the last state it reported.
 *
 * The state is kept here for the tray, which has to say what is happening
 * without a window open. It is a copy of what the service said, never a source:
 * nothing in this process decides anything about a session.
 */
let link: ServiceLink | null = null;
let lastState: CoreState | null = null;
let connection: ConnectionState = 'connecting';

// ── notifications ───────────────────────────────────────────────────────────

/**
 * Toasts still on screen. Held so a click handler is not garbage-collected
 * away while its toast is showing — Electron drops the callback, and the click
 * does nothing, if nothing keeps the `Notification` alive.
 *
 * Bounded, because Windows does not promise a `close` event for every toast
 * (one that times out into the Action Center may never send one), and an
 * unbounded set would grow for as long as the window stays open.
 */
const liveToasts = new Set<Notification>();
const MAX_LIVE_TOASTS = 20;

function showNotice(notice: Notice): void {
  if (Notification.isSupported()) {
    const toast = new Notification({
      title: notice.title,
      body: notice.body,
      icon: appIcon(),
    });
    if (liveToasts.size >= MAX_LIVE_TOASTS) {
      const oldest = liveToasts.values().next().value;
      if (oldest !== undefined) liveToasts.delete(oldest);
    }
    liveToasts.add(toast);
    toast.on('click', () => {
      window?.show();
      window?.focus();
    });
    toast.on('close', () => liveToasts.delete(toast));
    toast.show();
  }
  if (notice.urgent && settings.notifications.popupWindow) {
    window?.show();
    window?.focus();
  }
}

const notifier = new Notifier({
  settings: () => settings.notifications,
  show: showNotice,
  monotonic: () => performance.now(),
  // The same 12/24-hour choice as the window, which mirrors it here
  // (`AppSettings.use24Hour`), so a toast never reads differently from the app.
  timeOfDay: (wallClock) =>
    new Date(wallClock).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: !settings.use24Hour,
    }),
});

/** Schedules and profile names, for warnings. Refreshed at most once a minute. */
let schedules: readonly ScheduleRule[] = [];
let profileNames: readonly { id: string; name: string }[] = [];
let schedulesFetchedAt = Number.NEGATIVE_INFINITY;

async function refreshSchedules(): Promise<void> {
  if (link === null) return;
  try {
    const [rules, profiles] = await Promise.all([
      link.request('schedules.list', undefined),
      link.request('profiles.list', undefined),
    ]);
    schedules = rules as readonly ScheduleRule[];
    profileNames = (profiles as readonly Profile[]).map((p) => ({
      id: p.id,
      name: p.name,
    }));
    schedulesFetchedAt = performance.now();
  } catch {
    // The next tick asks again; a warning a minute late beats a crashed timer.
  }
}

/**
 * The advance-warning clock.
 *
 * The service only sends state while something is running, so an idle machine
 * would never get a warning timed off state events. This ticks on its own and
 * asks the service for the time each tick (`CoreState.nowWallClock`) — the same
 * clock the scheduler fires against, and one that is still right after the
 * machine wakes from sleep, which a reading extrapolated from an old one is not.
 *
 * The reply only answers "what time is it, and is a session holding the
 * machine"; it is never fed to the notifier as a state change. A poll can
 * arrive after a newer state event, and diffing it would announce changes
 * backwards.
 */
async function scheduleTick(): Promise<void> {
  if (connection !== 'connected' || link === null) return;
  let state: CoreState;
  try {
    state = (await link.request('state.get', undefined)) as CoreState;
  } catch {
    return;
  }
  if (performance.now() - schedulesFetchedAt > 60_000) await refreshSchedules();
  notifier.onScheduleTick({
    rules: schedules,
    profiles: profileNames,
    nowWallClock: state.nowWallClock,
    // A schedule cannot start while restrictions are applied, so "starts in
    // five minutes" would be untrue.
    enforcing: isEnforcing(state.sessionState),
  });
}

/** After connecting: a fresh state to diff against, so nothing stale is announced. */
async function primeFromService(): Promise<void> {
  if (link === null) return;
  try {
    const state = (await link.request('state.get', undefined)) as CoreState;
    lastState = state;
    notifier.prime(state);
    refreshTray();
  } catch {
    // The next state event primes it instead.
  }
  await refreshSchedules();
}

// ── opening at sign-in ──────────────────────────────────────────────────────

/** Only an installed build can register itself; see `ShellState`. */
const signInAvailable = app.isPackaged && process.platform === 'win32';
let launchAtSignIn = false;

/**
 * `DOMAIN\user` of the person running the window. Read from the elevated
 * process's environment, which is the same account for an administrator
 * approving their own prompt — see `SignInTaskSpec.userId` for the one case
 * where it is not.
 */
const userId = `${process.env['USERDOMAIN'] ?? ''}\\${process.env['USERNAME'] ?? ''}`;

const signInTask = new SignInTask({
  name: signInTaskName(userId),
  run: (command, args) =>
    new Promise<RunResult>((resolve) => {
      execFile(command, [...args], { windowsHide: true }, (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof err.code === 'number' ? err.code : 1;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    }),
  writeTemp: (xml) => {
    const path = join(tmpdir(), `cloak-sign-in-${randomUUID()}.xml`);
    // UTF-16LE with its byte-order mark (FF FE): what the XML declaration
    // claims and what `schtasks /xml` reads. Node writes no BOM on its own,
    // so the two bytes are written explicitly rather than hidden in a string.
    writeFileSync(
      path,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]),
    );
    return path;
  },
  removeTemp: (path) => unlinkSync(path),
});

function signInSpec(s: AppSettings): Parameters<SignInTask['register']>[0] {
  return {
    exePath: process.execPath,
    userId,
    args: s.startInTray ? [START_IN_TRAY_FLAG] : [],
  };
}

function shellState(): ShellState {
  return { settings, launchAtSignIn, launchAtSignInAvailable: signInAvailable };
}

/**
 * Applies a change from the Settings screen.
 *
 * The patch is untrusted input from the renderer and is re-validated as a
 * whole (`applyAppSettingsPatch`). The sign-in task is re-registered when
 * "start in the tray" changes, because the flag lives in the task itself.
 *
 * Windows is asked first and the change is kept only if it agreed: a refused
 * task must not leave "start in the tray" saved as on while the task that
 * carries the flag still says off.
 */
async function changeShell(patch: AppSettingsPatch): Promise<ShellState> {
  const next = applyAppSettingsPatch(settings, patch);

  if (signInAvailable) {
    const want =
      typeof patch.launchAtSignIn === 'boolean' ? patch.launchAtSignIn : launchAtSignIn;
    if (want && (!launchAtSignIn || settings.startInTray !== next.startInTray)) {
      await signInTask.register(signInSpec(next));
      launchAtSignIn = true;
    } else if (!want && launchAtSignIn) {
      await signInTask.unregister();
      launchAtSignIn = false;
    }
  }

  settingsFile.save(next);
  settings = next;
  return shellState();
}

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

app.whenReady().then(
  () => {
    // app.exit() above ends the process; belt and braces so a non-elevated
    // instance can never open a window that cannot reach the key.
    if (needsElevation) return;
    window = createWindow();
    tray = createTray();
    watchShowRequests();

    link = new ServiceLink({
      // Only a development build starts a service. In production one is
      // registered with Windows, and a second core would be a second thing
      // convinced it owns the hosts file.
      mayStart: isDev,
      corePath: coreEntryPoint(app.isPackaged, import.meta.dirname),
      onEvent: (event: CoreEvent) => {
        if (event.type === 'state') {
          lastState = event.state;
          refreshTray();
        }
        notifier.onEvent(event);
        broadcast('cloak:event', event);
      },
      onConnection: (state, detail) => {
        connection = state;
        if (state !== 'connected') {
          lastState = null;
          // Forget the old state: the first one after reconnecting must not be
          // read as everything that changed while nobody was listening.
          notifier.prime(null);
        } else {
          void primeFromService();
        }
        refreshTray();
        broadcast('cloak:connection', { state, detail });
      },
      onLog: (message) => console.log(`[cloak-app] ${message}`),
    });
    link.start();

    // The relay. It adds nothing and decides nothing — every refusal in Cloak is
    // made by the service, so this passes the error through unchanged rather
    // than interpreting it.
    ipcMain.handle('cloak:request', async (_e, method: RequestName, params: unknown) => {
      if (link === null)
        throw new Error('[E_NO_SERVICE] The Cloak service is not connected.');
      try {
        return await link.request(method, params);
      } catch (err) {
        // Electron's `invoke` carries only a message string across the boundary,
        // so the service's error code is prefixed into it and recovered on the
        // other side. Without this every refusal arrives as an indistinguishable
        // failure and the interface cannot tell "a session is locked" from "the
        // service is not running" — two things that need completely different
        // words in front of the user.
        const code = (err as { code?: string }).code ?? 'E_REQUEST_FAILED';
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`[${code}] ${message}`);
      }
    });

    ipcMain.handle('cloak:connection', () => ({
      state: connection,
      detail: link?.detail ?? null,
    }));

    ipcMain.handle('cloak:timer:keep-on-top', () => {
      openMiniTimer();
    });
    ipcMain.handle('cloak:timer:back', () => {
      closeMiniTimer();
      window?.show();
      window?.focus();
    });
    ipcMain.handle('cloak:timer:close', () => {
      closeMiniTimer();
    });

    ipcMain.handle('cloak:shell:get', () => shellState());
    ipcMain.handle('cloak:shell:set', (_e, patch: AppSettingsPatch) =>
      changeShell(typeof patch === 'object' && patch !== null ? patch : {}),
    );

    // Whether a sign-in task is already there, asked once rather than assumed.
    if (signInAvailable) {
      void signInTask.registered().then((r) => {
        launchAtSignIn = r;
      });
    }

    setInterval(() => void scheduleTick(), 30_000).unref();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) window = createWindow();
      else window?.show();
    });
  },
  (err: unknown) => {
    console.error('Cloak failed to start:', err);
    app.quit();
  },
);

/** Brings the main window back from the tray, the taskbar or behind others. */
function bringForward(): void {
  if (window === null || window.isDestroyed()) {
    window = createWindow();
    return; // ready-to-show shows it
  }
  if (window.isMinimized()) window.restore();
  window.show();
  // Windows keeps a background process from taking the foreground, so a show
  // asked for by another launch can open behind other windows. Briefly
  // topmost lifts it above them; focus then lands on it.
  window.setAlwaysOnTop(true);
  window.moveTop();
  window.focus();
  window.setAlwaysOnTop(false);
}

app.on('second-instance', (_e, argv) => {
  // A sign-in launch finding Cloak already open has nothing to bring forward.
  if (argv.includes(START_IN_TRAY_FLAG)) return;
  bringForward();
});

/**
 * Show requests from un-elevated launches (see show-request.ts). The file is
 * removed as soon as it is seen, which is how the launcher knows it was heard.
 */
function watchShowRequests(): void {
  const dir = app.getPath('userData');
  const request = showRequestPath(dir);
  const take = (): void => {
    if (!existsSync(request)) return;
    try {
      unlinkSync(request);
    } catch {
      return;
    }
    bringForward();
  };
  try {
    mkdirSync(dir, { recursive: true });
    watch(dir, (_event, name) => {
      if (name === null || name === SHOW_REQUEST_FILE) take();
    }).unref();
  } catch (err) {
    console.error('Cloak could not watch for show requests:', err);
  }
  take();
}

// Deliberately not quitting on window-all-closed: the tray is the app's home.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && isQuitting) app.quit();
});

app.on('before-quit', () => {
  isQuitting = true;
  tray?.destroy();
});
