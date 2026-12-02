import { describe, expect, it } from "vitest";
import { bottomCover } from "@/components/ui/toaster";
import { MAX_TOASTS, ToastStore, type ToastTimers } from "./toast";

/** Timers the test runs by hand. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let seq = 0;
  const timers: ToastTimers = {
    set: (fn, ms) => {
      pending.set(++seq, { fn, ms });
      return seq;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  return { timers, pending, fireAll: () => [...pending.values()].forEach((t) => t.fn()) };
}

describe("toasts", () => {
  it("never shows more than three: the oldest makes room", () => {
    const store = new ToastStore(manualTimers().timers);
    for (const n of [1, 2, 3, 4, 5]) store.info(`Change ${n}`);
    expect(MAX_TOASTS).toBe(3);
    expect(store.state.items.map((t) => t.message)).toEqual(["Change 3", "Change 4", "Change 5"]);
  });

  it("collapses an identical toast right after itself into one, and keeps it a while longer", () => {
    const { timers, pending } = manualTimers();
    const store = new ToastStore(timers);
    const first = store.info('Chose "Grand North"');
    const again = store.info('Chose "Grand North"');
    expect(again).toBe(first);
    expect(store.state.items).toHaveLength(1);
    // One timer for it, restarted: the first one was cleared.
    expect(pending.size).toBe(1);

    store.error('Chose "Grand North"'); // another kind is another toast
    store.info("Something else");
    store.info('Chose "Grand North"'); // not right after itself
    expect(store.state.items.map((t) => `${t.kind}: ${t.message}`)).toEqual([
      'error: Chose "Grand North"',
      "info: Something else",
      'info: Chose "Grand North"',
    ]);
  });

  it("keeps the newest action when an identical toast with an action collapses", () => {
    const store = new ToastStore(manualTimers().timers);
    const calls: string[] = [];
    store.info("Removed Bath", { label: "Undo", run: () => calls.push("first") });
    store.info("Removed Bath", { label: "Undo", run: () => calls.push("second") });
    expect(store.state.items).toHaveLength(1);
    store.state.items[0]!.action!.run();
    expect(calls).toEqual(["second"]);
  });

  it("goes away after its time, and a collapsed one only after the later time", () => {
    const { timers, pending, fireAll } = manualTimers();
    const store = new ToastStore(timers);
    store.info("Saved");
    store.info("Saved");
    expect([...pending.values()].map((t) => t.ms)).toEqual([4000]);
    fireAll();
    expect(store.state.items).toEqual([]);
  });

  it("keeps clear of the highest thing at the bottom, and lets go when it closes", () => {
    const store = new ToastStore(manualTimers().timers);
    expect(store.state.clearance).toBe(0);
    store.keepClear("composer", 120.4);
    store.keepClear("sheet", 300);
    expect(store.state.clearance).toBe(300);
    store.release("sheet");
    expect(store.state.clearance).toBe(121);
    store.release("composer");
    expect(store.state.clearance).toBe(0);
  });
});

describe("bottomCover", () => {
  it("is the height from the top of something that reaches the bottom of the screen", () => {
    expect(bottomCover({ top: 700, bottom: 844 }, 844)).toBe(144);
    // A sub-pixel short of the bottom still counts.
    expect(bottomCover({ top: 500, bottom: 843.5 }, 844)).toBe(344);
  });

  it("is 0 for something that does not reach the bottom (a centred dialog)", () => {
    expect(bottomCover({ top: 300, bottom: 540 }, 844)).toBe(0);
  });
});
