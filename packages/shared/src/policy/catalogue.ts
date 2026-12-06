/**
 * Applications and browsers Cloak can name, for the profile editor to offer.
 *
 * This exists because of a bug the first Windows run found. The shipped profiles
 * allowed `chrome.exe`, `msedge.exe` and `firefox.exe` and nothing else, and the
 * first machine to run them used **Brave** — which under default-deny outbound
 * meant a browser with no internet for the whole session, while the protection
 * panel cheerfully reported everything healthy. Hard-coding executable names into
 * defaults is the wrong shape: Cloak cannot know what someone uses, and guessing
 * wrong breaks the web rather than focusing it.
 *
 * The answer is two-part. Enforcement already resolves a *catalogue* against what
 * is installed, so an unknown name costs nothing. This file is the other half:
 * the same knowledge, with human names attached, so the editor can offer "Brave"
 * rather than asking someone to know that its executable is `brave.exe`.
 *
 * A catalogue, not a limit. Anything here is a shortcut; the editor also takes a
 * typed executable name or a full path, and always will — the point is to save
 * typing, never to decide what someone is allowed to run.
 */

export interface CatalogueEntry {
  /** Executable basename, lower case. What the policy actually stores. */
  readonly exe: string;
  /** What a person calls it. */
  readonly name: string;
}

/**
 * Browsers, by executable.
 *
 * Kept as the single source for both the editor and the firewall adapter, which
 * resolves it against the App Paths registry at apply time. Two copies of this
 * list would drift, and the way it would show up is a browser the editor offered
 * that enforcement then had no rule for.
 */
export const BROWSER_CATALOGUE: readonly CatalogueEntry[] = Object.freeze([
  { exe: 'msedge.exe', name: 'Microsoft Edge' },
  { exe: 'chrome.exe', name: 'Google Chrome' },
  { exe: 'firefox.exe', name: 'Firefox' },
  { exe: 'brave.exe', name: 'Brave' },
  { exe: 'vivaldi.exe', name: 'Vivaldi' },
  { exe: 'opera.exe', name: 'Opera' },
  { exe: 'opera_gx.exe', name: 'Opera GX' },
  { exe: 'arc.exe', name: 'Arc' },
  { exe: 'zen.exe', name: 'Zen' },
  { exe: 'librewolf.exe', name: 'LibreWolf' },
  { exe: 'waterfox.exe', name: 'Waterfox' },
  { exe: 'floorp.exe', name: 'Floorp' },
  { exe: 'thorium.exe', name: 'Thorium' },
  { exe: 'chromium.exe', name: 'Chromium' },
  { exe: 'iexplore.exe', name: 'Internet Explorer' },
]);

/** Just the executables, which is what the enforcement layer wants. */
export const KNOWN_BROWSERS: readonly string[] = Object.freeze(
  BROWSER_CATALOGUE.map((b) => b.exe),
);

/** Applications people commonly want to keep, grouped so the editor can section them. */
export const APP_CATALOGUE: readonly {
  readonly group: string;
  readonly apps: readonly CatalogueEntry[];
}[] = Object.freeze([
  {
    group: 'Writing and notes',
    apps: [
      { exe: 'winword.exe', name: 'Microsoft Word' },
      { exe: 'onenote.exe', name: 'OneNote' },
      { exe: 'obsidian.exe', name: 'Obsidian' },
      { exe: 'notion.exe', name: 'Notion' },
      { exe: 'notepad.exe', name: 'Notepad' },
      { exe: 'acrobat.exe', name: 'Adobe Acrobat' },
    ],
  },
  {
    group: 'Development',
    apps: [
      { exe: 'code.exe', name: 'Visual Studio Code' },
      { exe: 'windowsterminal.exe', name: 'Windows Terminal' },
      { exe: 'powershell.exe', name: 'PowerShell' },
      { exe: 'pwsh.exe', name: 'PowerShell 7' },
      { exe: 'cmd.exe', name: 'Command Prompt' },
      { exe: 'git-bash.exe', name: 'Git Bash' },
      { exe: 'pycharm64.exe', name: 'PyCharm' },
      { exe: 'idea64.exe', name: 'IntelliJ IDEA' },
      { exe: 'docker desktop.exe', name: 'Docker Desktop' },
    ],
  },
  {
    group: 'Study and maths',
    apps: [
      { exe: 'excel.exe', name: 'Microsoft Excel' },
      { exe: 'calc.exe', name: 'Calculator' },
      { exe: 'anki.exe', name: 'Anki' },
      { exe: 'zotero.exe', name: 'Zotero' },
      { exe: 'mathematica.exe', name: 'Mathematica' },
      { exe: 'matlab.exe', name: 'MATLAB' },
    ],
  },
  {
    group: 'Meetings',
    apps: [
      { exe: 'teams.exe', name: 'Microsoft Teams' },
      { exe: 'zoom.exe', name: 'Zoom' },
      { exe: 'slack.exe', name: 'Slack' },
    ],
  },
  {
    group: 'Usually a distraction',
    apps: [
      { exe: 'discord.exe', name: 'Discord' },
      { exe: 'steam.exe', name: 'Steam' },
      { exe: 'epicgameslauncher.exe', name: 'Epic Games' },
      { exe: 'spotify.exe', name: 'Spotify' },
      { exe: 'telegram.exe', name: 'Telegram' },
      { exe: 'whatsapp.exe', name: 'WhatsApp' },
    ],
  },
  {
    group: 'System',
    apps: [
      { exe: 'explorer.exe', name: 'File Explorer' },
      { exe: 'snippingtool.exe', name: 'Snipping Tool' },
    ],
  },
]);

/** The human name for an executable, or the executable itself if it is unknown. */
export function displayNameOf(exe: string): string {
  const key = exe.toLowerCase();
  const browser = BROWSER_CATALOGUE.find((b) => b.exe === key);
  if (browser !== undefined) return browser.name;
  for (const group of APP_CATALOGUE) {
    const app = group.apps.find((a) => a.exe === key);
    if (app !== undefined) return app.name;
  }
  return exe;
}
