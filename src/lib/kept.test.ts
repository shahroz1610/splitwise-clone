import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import type { ExpenseInput } from "./types";

const device = { installed: true, cookies: ["sb-local-auth-token.0=x", "other=1"] };
Object.assign(globalThis, {
  window: { matchMedia: () => ({ matches: device.installed }) },
  document: {
    get cookie() {
      return device.cookies.join("; ");
    },
    set cookie(value: string) {
      const name = value.split("=")[0];
      device.cookies = device.cookies.filter((c) => c.split("=")[0] !== name);
    },
  },
});

// It keeps a connection open, so each test gets the module and an empty storage of its own.
let kept: typeof import("./kept");
let count = 0;
beforeEach(async () => {
  device.installed = true;
  device.cookies = ["sb-local-auth-token.0=x", "other=1"];
  globalThis.indexedDB = new IDBFactory();
  kept = await import(`./kept?${++count}`);
});

const LIST = "/api/groups";
const state = (id: string) => `/api/groups/${id}/state`;
const list = (account: string, ...groups: string[]) => ({ viewer: { account }, groups: groups.map((id) => ({ id })) });
const keep = async (path: string, data: { viewer: { account: string } }) => kept.keepCopy(await kept.keepingSince(), path, data);
const input = { description: "Tea", amount_cents: 300 } as ExpenseInput;
const waiting = (id: string, account = "anna", more = {}) => ({
  ...{ id, account, group: "g1", group_name: "Flat", currency: "USD", input, at: 1, tried: false, insisted: false, refused: null, problem: null },
  ...more,
});
const add = async (...item: Parameters<typeof waiting>) => kept.keepWaiting(await kept.keepingSince(), waiting(...item));
const ids = async (account = "anna") => (await kept.waitingOf(account))?.map((w) => w.id);

/** Change what's stored behind its back. */
async function store<T>(name: string, work: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const asked = indexedDB.open("splitwisely");
    asked.onsuccess = () => resolve(asked.result);
  });
  const asked = work(db.transaction(name, "readwrite").objectStore(name));
  await new Promise((resolve) => (asked.onsuccess = resolve));
  db.close();
  return asked.result;
}

describe("copies", () => {
  test("are what was last loaded, with when that was", async () => {
    const before = Date.now();
    await keep(LIST, list("anna", "g1"));
    await keep(state("g1"), { viewer: { account: "anna" } });
    expect(await kept.readCopy(LIST)).toMatchObject({ account: "anna", data: list("anna", "g1") });
    expect((await kept.readCopy(LIST))!.at).toBeGreaterThanOrEqual(before);
    expect(await kept.readCopy(state("g2"))).toBeNull();
  });

  test("are neither made nor shown in a browser tab", async () => {
    await keep(LIST, list("anna"));
    device.installed = false;
    expect(await kept.readCopy(LIST)).toBeNull();
    await keep(state("g1"), { viewer: { account: "anna" } });
    device.installed = true;
    expect(await kept.readCopy(state("g1"))).toBeNull();
  });

  test("aren't shown once the browser has no sign-in", async () => {
    await keep(LIST, list("anna"));
    device.cookies = ["other=1"];
    expect(await kept.readCopy(LIST)).toBeNull();
  });

  test.each([true, false])("of one account go when another one loads something (installed: %p)", async (installed) => {
    await keep(LIST, list("anna", "g1"));
    await keep(state("g1"), { viewer: { account: "anna" } });
    device.installed = installed;
    await keep(state("g2"), { viewer: { account: "ben" } });
    device.installed = true;
    expect([await kept.readCopy(LIST), await kept.readCopy(state("g1"))]).toEqual([null, null]);
    expect((await kept.readCopy(state("g2")))?.account).toBe(installed ? "ben" : undefined);
  });

  test("of groups that aren't on the list any more go", async () => {
    for (const id of ["g1", "g2"]) await keep(state(id), { viewer: { account: "anna" } });
    await keep(LIST, list("anna", "g2"));
    expect(await kept.readCopy(state("g1"))).toBeNull();
    expect(await kept.readCopy(state("g2"))).not.toBeNull();
  });

  test("of a group that's gone go, also from the list", async () => {
    await keep(LIST, list("anna", "g1", "g2"));
    await keep(state("g1"), { viewer: { account: "anna" } });
    await kept.dropGroupCopy("g1");
    expect(await kept.readCopy(state("g1"))).toBeNull();
    expect((await kept.readCopy<ReturnType<typeof list>>(LIST))!.data.groups).toEqual([{ id: "g2" }]);
  });

  test.each(["dropCopies", "dropEverything", "dropGroupCopy"] as const)("aren't made from an answer that was asked for before %s", async (drop) => {
    const since = await kept.keepingSince();
    await kept[drop]("g1");
    await kept.keepCopy(since, state("g1"), { viewer: { account: "anna" } });
    expect(await kept.readCopy(state("g1"))).toBeNull();
  });

  test("in the format of another version are left out, and replaced", async () => {
    await keep(LIST, list("anna"));
    await store("copies", (s) => s.put({ path: LIST, account: "anna", at: 1, data: "?", format: 99 }));
    expect(await kept.readCopy(LIST)).toBeNull();
    await keep(LIST, list("anna"));
    expect(await kept.readCopy(LIST)).not.toBeNull();
  });
});

describe("waiting expenses", () => {
  test("belong to one account, in the order they were added", async () => {
    await add("b", "anna", { at: 2 });
    await add("a", "anna", { at: 3 });
    await add("c", "ben");
    expect([await ids(), await ids("ben"), await ids("cleo")]).toEqual([["b", "a"], ["c"], []]);
    expect(await kept.countWaiting()).toBe(3);
  });

  test("stay when the sign-in ends or someone else loads something, and copies go", async () => {
    await add("a");
    await keep(LIST, list("anna"));
    await kept.dropCopies();
    await keep(LIST, list("ben"));
    expect(await ids()).toEqual(["a"]);
  });

  test("go when their account signs out, and one that was being sent then isn't kept", async () => {
    await add("a");
    await add("c", "ben");
    const since = await kept.keepingSince();
    expect([await kept.countWaiting("anna"), await kept.countWaiting("ben"), await kept.countWaiting()]).toEqual([1, 1, 2]);
    expect(await kept.dropEverything("anna")).toBe(true);
    expect(await kept.keepWaiting(since, waiting("b"))).toBe(false);
    // What someone else has here isn't lost: whoever signs out can't see it.
    expect([await ids(), await ids("ben")]).toEqual([[], ["c"]]);
  });

  test("are replaced by a corrected one, also under another id", async () => {
    await add("a");
    const since = await kept.keepingSince();
    await kept.keepWaiting(since, waiting("a", "anna", { problem: "later" }), "a");
    expect(await kept.waitingOf("anna")).toMatchObject([{ id: "a", problem: "later" }]);
    await kept.keepWaiting(since, waiting("b"), "a");
    expect(await ids()).toEqual(["b"]);
  });

  test("aren't changed or deleted for something that was read before they were corrected", async () => {
    await add("a");
    const [old] = (await kept.waitingOf("anna"))!;
    await add("a", "anna", { input: { ...input, amount_cents: 500 } });
    expect(await kept.changeWaiting(old, null)).toBeNull();
    expect(await kept.changeWaiting(old, { tried: true })).toBeNull();
    const [now] = (await kept.waitingOf("anna"))!;
    expect(now).toMatchObject({ tried: false, input: { amount_cents: 500 } });
    expect(await kept.changeWaiting(now, { tried: true })).toMatchObject({ tried: true });
    expect(await kept.changeWaiting(now, null)).not.toBeNull();
    expect(await ids()).toEqual([]);
  });

  test("of a version that isn't known here stay, count, and aren't sent", async () => {
    await add("a");
    await store("waiting", (s) => s.put({ id: "new", account: "anna", format: 99 }));
    expect(await ids()).toEqual(["a"]);
    expect(await kept.countWaiting()).toBe(2);
    await keep(LIST, list("anna"));
    expect(await store("waiting", (s) => s.count())).toBe(2);
  });

  test("tell this page and the others about it", async () => {
    const heard: string[] = [];
    kept.onNews("waiting", () => heard.push("here"));
    const other = new BroadcastChannel("splitwisely");
    other.onmessage = ({ data }) => heard.push(data);
    await add("a");
    await kept.dropEverything("anna");
    await Bun.sleep(20);
    other.close();
    expect(heard).toEqual(["here", "waiting", "signed out"]);
  });
});

describe("storage that doesn't work", () => {
  const nothing = async () => {
    expect(await kept.keepingSince()).toBeNull();
    await keep(LIST, list("anna"));
    expect(await kept.readCopy(LIST)).toBeNull();
    expect(await add("a")).toBe(false);
    // Not that there's nothing: nobody knows.
    expect([await kept.waitingOf("anna"), await kept.countWaiting()]).toEqual([null, null]);
    expect(await kept.dropEverything("anna")).toBe(false);
  };
  const quiet = () => spyOn(console, "warn").mockImplementation(() => {});

  test("because there is none", async () => {
    const warn = quiet();
    globalThis.indexedDB = undefined as unknown as IDBFactory;
    await nothing();
    warn.mockRestore();
  });

  test("because it can't be opened", async () => {
    const warn = quiet();
    spyOn(globalThis.indexedDB, "open").mockImplementation(() => {
      throw new DOMException("Not here.", "SecurityError");
    });
    await nothing();
    warn.mockRestore();
  });

  test("because it's full: what was there stays, and nothing claims to be kept", async () => {
    const warn = quiet();
    await add("a");
    const { put } = IDBObjectStore.prototype;
    const full = spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
      if (this.name === "waiting") throw new DOMException("Full.", "QuotaExceededError");
      return put.call(this, value, key as IDBValidKey);
    });
    // Also when it's in place of another one, which must not be lost then.
    expect(await kept.keepWaiting(await kept.keepingSince(), waiting("b"), "a")).toBe(false);
    full.mockRestore();
    expect(await ids()).toEqual(["a"]);
    warn.mockRestore();
  });

  test("because it doesn't answer", async () => {
    const warn = quiet();
    spyOn(globalThis.indexedDB, "open").mockImplementation(() => ({}) as IDBOpenDBRequest);
    expect(await kept.keepingSince()).toBeNull();
    warn.mockRestore();
  });

  /** Someone else's turn, for so long that nobody waits for it. */
  async function occupy(ms: number) {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const asked = indexedDB.open("splitwisely");
      asked.onsuccess = () => resolve(asked.result);
    });
    const store = db.transaction(["waiting", "since"], "readwrite").objectStore("since");
    const until = Date.now() + ms;
    const goOn = () => {
      if (Date.now() < until) store.get("now").onsuccess = () => goOn();
      else db.close();
    };
    goOn();
  }

  test("in time: what's said to have failed isn't done later either", async () => {
    const warn = quiet();
    await add("a");
    const since = await kept.keepingSince();
    await occupy(3400);
    expect(await kept.keepWaiting(since, waiting("b"), "a")).toBe(false);
    await Bun.sleep(700);
    expect(await ids()).toEqual(["a"]);
    warn.mockRestore();
  }, 10_000);

  test("in time to open it: nothing begins after that", async () => {
    const warn = quiet();
    await add("a");
    const since = await kept.keepingSince();
    kept = await import(`./kept?${++count}`);
    const { open } = indexedDB;
    const slow = spyOn(globalThis.indexedDB, "open").mockImplementation((...args) => {
      const asked = {} as IDBOpenDBRequest;
      const real = open.apply(indexedDB, args);
      real.onsuccess = async () => {
        await Bun.sleep(3300);
        Object.assign(asked, { result: real.result }).onsuccess!(new Event("success"));
      };
      return asked;
    });
    expect(await kept.keepWaiting(since, waiting("b"))).toBe(false);
    await Bun.sleep(600);
    slow.mockRestore();
    expect(await ids()).toEqual(["a"]);
    warn.mockRestore();
  }, 10_000);

  test("in time and can't be stopped: it says that nobody knows, and shows it if it was kept after all", async () => {
    const warn = quiet();
    await add("a");
    const since = await kept.keepingSince();
    const heard = mock(() => {});
    // What it's like while it's being written.
    const abort = spyOn(IDBTransaction.prototype, "abort").mockImplementation(() => {
      throw new DOMException("It's being written.", "InvalidStateError");
    });
    await occupy(6400);
    const stop = kept.onNews("waiting", heard);
    expect(await kept.keepWaiting(since, waiting("b"))).toBeNull();
    expect(heard).toHaveBeenCalledTimes(0);
    await Bun.sleep(700);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await ids()).toEqual(["a", "b"]);
    stop();
    abort.mockRestore();
    warn.mockRestore();
  }, 15_000);

  test("because the system closed it, only once", async () => {
    await add("a");
    // What closing it from outside looks like: the next transaction can't start.
    const { transaction } = IDBDatabase.prototype;
    const closed = spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(() => {
      throw new DOMException("Closing.", "InvalidStateError");
    });
    expect(await ids()).toEqual(["a"]);
    closed.mockRestore();
    expect(IDBDatabase.prototype.transaction).toBe(transaction);
  });
});

test("forgetting the sign-in takes its cookies and no others", () => {
  device.cookies.push("sb-local-auth-token.1=y", "sb-local-auth-token-code-verifier=z");
  expect(kept.hasSession()).toBe(true);
  expect(kept.forgetSession()).toBe(true);
  expect(device.cookies).toEqual(["other=1", "sb-local-auth-token-code-verifier=z"]);
});
