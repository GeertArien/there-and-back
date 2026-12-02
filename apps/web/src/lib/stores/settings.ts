import { Store } from "./store";

/** The part of `localStorage` the settings use, so tests can pass a fake. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const NAME_KEY = "there-and-back.name";
export const TOKEN_KEY = "there-and-back.token";
const NAME_MAX = 40;

export interface SettingsState {
  /** Who I am in the change log (sent as X-Actor); "" until asked. */
  name: string;
  /** The shared bearer token; "" when the server needs none (or it is not known yet). */
  token: string;
  /** The server refused a request with 401: the token is missing or wrong. */
  needsToken: boolean;
  /** Settings opened by hand from the trip header. */
  open: boolean;
}

/** localStorage can throw (private mode, storage full); settings then live in memory only. */
function read(storage: KeyValueStorage | null, key: string): string {
  try {
    return storage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function write(storage: KeyValueStorage | null, key: string, value: string): void {
  try {
    if (value) storage?.setItem(key, value);
    else storage?.removeItem(key);
  } catch {
    // Kept in memory for this session; see read().
  }
}

/** A name as the server will keep it: one line, trimmed, at most 40 characters. */
export function cleanName(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_MAX).trim();
}

/**
 * Name and token, remembered on this device. The settings sheet shows itself
 * when no name is set yet (the first run), when the server answered 401, or
 * when opened from the header; see {@link SettingsStore.sheet}.
 */
export class SettingsStore extends Store<SettingsState> {
  constructor(private readonly storage: KeyValueStorage | null) {
    super({ name: cleanName(read(storage, NAME_KEY)), token: read(storage, TOKEN_KEY).trim(), needsToken: false, open: false });
  }

  /** Save what the sheet holds, and close it. */
  save(values: { name: string; token: string }): void {
    const name = cleanName(values.name);
    const token = values.token.trim();
    write(this.storage, NAME_KEY, name);
    write(this.storage, TOKEN_KEY, token);
    this.setState({ name, token, needsToken: false, open: false });
  }

  /** The server answered 401: ask for the token. */
  unauthorized(): void {
    if (!this.state.needsToken) this.setState({ needsToken: true });
  }

  openSheet(): void {
    if (!this.state.open) this.setState({ open: true });
  }

  /** Close a sheet opened by hand; the first-run and 401 sheets stay until saved. */
  closeSheet(): void {
    if (this.state.open) this.setState({ open: false });
  }

  /**
   * Whether the sheet shows, and why: "first-run" (no name yet), "token"
   * (the server wants a token), "settings" (opened by hand), or null.
   */
  get sheet(): "first-run" | "token" | "settings" | null {
    return sheetFor(this.state);
  }
}

export function sheetFor(state: SettingsState): "first-run" | "token" | "settings" | null {
  if (!state.name) return "first-run";
  if (state.needsToken) return "token";
  if (state.open) return "settings";
  return null;
}

function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export const settingsStore = new SettingsStore(browserStorage());
