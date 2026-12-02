import { describe, expect, it } from "vitest";
import { NAME_KEY, SettingsStore, TOKEN_KEY, cleanName, type KeyValueStorage } from "./settings";

class MemoryStorage implements KeyValueStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe("settings store", () => {
  it("asks for a name on the first run, and remembers it on this device", () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    expect(store.sheet).toBe("first-run");
    store.save({ name: "  Ann ", token: "" });
    expect(store.state.name).toBe("Ann");
    expect(store.sheet).toBeNull();
    expect(storage.getItem(NAME_KEY)).toBe("Ann");
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
    expect(new SettingsStore(storage).state).toMatchObject({ name: "Ann", token: "" });
  });

  it("asks for the token after a 401, until it is saved", () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    store.save({ name: "Ann", token: "" });
    store.unauthorized();
    expect(store.sheet).toBe("token");
    store.closeSheet(); // the token sheet cannot be dismissed
    expect(store.sheet).toBe("token");
    store.save({ name: "Ann", token: "s3cret" });
    expect(store.sheet).toBeNull();
    expect(storage.getItem(TOKEN_KEY)).toBe("s3cret");
  });

  it("opens and closes by hand from the header", () => {
    const store = new SettingsStore(null);
    store.save({ name: "Ben", token: "" });
    store.openSheet();
    expect(store.sheet).toBe("settings");
    store.closeSheet();
    expect(store.sheet).toBeNull();
  });

  it("keeps working when storage throws (private mode)", () => {
    const broken: KeyValueStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const store = new SettingsStore(broken);
    store.save({ name: "Ann", token: "t" });
    expect(store.state).toMatchObject({ name: "Ann", token: "t" });
  });

  it("cleans a name as the server will: one line, at most 40 characters", () => {
    expect(cleanName(" Ann\n")).toBe("Ann");
    expect(cleanName("x".repeat(50))).toHaveLength(40);
  });
});
