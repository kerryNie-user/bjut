import { homedir } from "node:os";
import { posix, win32 } from "node:path";

interface PlatformPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value.length === 0 ? null : value;
}

export function userDataDirectory(appName: string, options: PlatformPathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", appName);
  if (platform === "win32") {
    const base = nonEmpty(env.LOCALAPPDATA) ?? nonEmpty(env.APPDATA) ?? win32.join(home, "AppData", "Local");
    return win32.join(base, appName);
  }
  return posix.join(nonEmpty(env.XDG_DATA_HOME) ?? posix.join(home, ".local", "share"), appName);
}
