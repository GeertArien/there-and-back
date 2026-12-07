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
 * Name and token, remembered on this device. The first-run sheet shows itself
 * when no name is set yet or when the server answered 401 (see
 * {@link SettingsStore.sheet}); otherwise both are changed on the Settings page.
 */
export class SettingsStore extends Store<SettingsState> {
  constructor(private readonly storage: KeyValueStorage | null) {
    super({ name: cleanName(read(storage, NAME_KEY)), token: read(storage, TOKEN_KEY).trim(), needsToken: false });
  }

  /** Save both, as the first-run sheet does; it then closes. */
  save(values: { name: string; token: string }): void {
    const name = cleanName(values.name);
    const token = values.token.trim();
    write(this.storage, NAME_KEY, name);
    write(this.storage, TOKEN_KEY, token);
    this.setState({ name, token, needsToken: false });
  }

  /** A new name (Settings → You); the next change is made under it. */
  saveName(value: string): void {
    const name = cleanName(value);
    if (!name) return;
    write(this.storage, NAME_KEY, name);
    this.setState({ name });
  }

  /** A token the server accepted (Settings → Access checks it first). */
  saveToken(value: string): void {
    const token = value.trim();
    write(this.storage, TOKEN_KEY, token);
    this.setState({ token, needsToken: false });
  }

  /** The server answered 401: ask for the token. */
  unauthorized(): void {
    if (!this.state.needsToken) this.setState({ needsToken: true });
  }

  /**
   * Whether the first-run sheet shows, and why: "first-run" (no name yet),
   * "token" (the server wants a token), or null. It cannot be dismissed:
   * the app can load nothing without the answer.
   */
  get sheet(): "first-run" | "token" | null {
    return sheetFor(this.state);
  }
}

export function sheetFor(state: SettingsState): "first-run" | "token" | null {
  if (!state.name) return "first-run";
  if (state.needsToken) return "token";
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
