/**
 * What's kept on this device for when there's no connection, in IndexedDB: a copy of what was last loaded, and expenses that are waiting to be sent.
 *
 * It's one account's group data on a device that others may use as well. So copies are only made and shown in the installed app, never in a browser tab, only
 * ever of one account, and only while the browser still has a sign-in. Whatever finds out that they're not for whoever is here deletes them.
 *
 * Storage can be full, switched off, or cleared by the system. Then nothing here throws: there's just nothing kept, and `keepWaiting` says so.
 */
import { isInstalled } from "./device";
import { newId } from "./new-id";
import type { ExpenseInput, GroupList } from "./types";

/** The next number if copies or waiting expenses get another shape. Copies in another one are dropped, and waiting expenses stay for the version that knows them. */
const FORMAT = 1;

export interface Copy<T = unknown> {
  /** What it's the answer to, like "/api/groups". */
  path: string;
  /** See `viewer.account`. */
  account: string;
  /** When it was loaded, by the clock of the device. Only to be shown. */
  at: number;
  data: T;
}

/** An expense that was added without a connection. */
export interface Waiting {
  /** Goes along when it's sent, see SentAs. It stays the same when the expense is corrected, because an earlier try may have got through. */
  id: string;
  /** Another one each time someone changes it. */
  version: string;
  account: string;
  group: string;
  group_name: string;
  /** What the group counted in when it was entered. */
  currency: string;
  input: ExpenseInput;
  at: number;
  /** Whether it was sent at least once, so that an earlier try may have got through. */
  tried: boolean;
  /** Someone looked at why it was refused and wants it like this, so it isn't checked again whether everyone on it is still there. */
  insisted: boolean;
  /**
   * Why it can't be saved as it is. Then it waits until someone corrects it. `saved` is the expense that an earlier try made with something else in it, or null if
   * that's deleted, and `seen` which version of it that was about.
   */
  refused: { message: string; code?: string; saved?: string | null; seen?: string } | null;
  /** What went wrong the last time, if it's tried again by itself. */
  problem: string | null;
}

type Stored<T> = T & { format: number };

/**
 * `copies` changes whenever copies are deleted, and `waiting` when someone signs out. An answer that was asked for before that, or an expense that was being
 * sent, isn't kept after it.
 */
interface Since {
  copies: number;
  waiting: number;
}

const COPIES = "copies";
const WAITING = "waiting";
const SINCE = "since";

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const asked = indexedDB.open("splitwisely", 1);
    asked.onupgradeneeded = () => {
      asked.result.createObjectStore(COPIES, { keyPath: "path" });
      asked.result.createObjectStore(WAITING, { keyPath: "id" });
      asked.result.createObjectStore(SINCE);
    };
    asked.onsuccess = () => {
      const db = asked.result;
      // Don't stand in the way of a newer version in another tab.
      db.onversionchange = () => close(db);
      db.onclose = () => close(db);
      resolve(db);
    };
    asked.onerror = () => reject(asked.error);
  }).catch((err) => {
    opening = null;
    throw err;
  });
  return opening;
}

function close(db: IDBDatabase) {
  db.close();
  opening = null;
}

const answer = <T>(asked: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
  });

/** Do something with all three, all or nothing. It's only done once it's on the disk. `otherwise` is the answer if that fails or takes too long. */
async function transaction<T>(mode: IDBTransactionMode, otherwise: T, work: (store: (name: string) => IDBObjectStore) => Promise<T>): Promise<T> {
  const run = async () => {
    const begin = (db: IDBDatabase) => db.transaction([COPIES, WAITING, SINCE], mode, { durability: "strict" });
    const db = await open();
    let tx: IDBTransaction;
    try {
      tx = begin(db);
    } catch {
      // Phones can close it while the app is in the background.
      close(db);
      tx = begin(await open());
    }
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    done.catch(() => {});
    try {
      const result = await work((name) => tx.objectStore(name));
      await done;
      return result;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // It's over already.
      }
      throw err;
    }
  };
  try {
    return await Promise.race([run(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The storage of this device doesn't answer.")), 3000))]);
  } catch (err) {
    console.warn("keeping something on this device failed", err);
    return otherwise;
  }
}

type Stores = (name: string) => IDBObjectStore;

const readSince = async (store: Stores): Promise<Since> => (await answer(store(SINCE).get("now"))) ?? { copies: 0, waiting: 0 };

/** Delete the copies that match. Returns whether there were any. */
async function deleteCopies(store: Stores, matches: (copy: Copy) => boolean) {
  const all = (await answer(store(COPIES).getAll())) as Copy[];
  const gone = all.filter(matches);
  for (const { path } of gone) store(COPIES).delete(path);
  const since = await readSince(store);
  store(SINCE).put({ ...since, copies: since.copies + 1 }, "now");
  return gone.length > 0;
}

/** Take this before asking for something that's to be kept. Null if nothing is kept here. */
export const keepingSince = (): Promise<Since | null> => transaction<Since | null>("readonly", null, readSince);

/** Keep what was loaded, if this is the installed app. In a tab this only makes sure that there's nothing of someone else. */
export async function keepCopy(since: Since | null, path: string, data: { viewer: { account: string } }) {
  const { account } = data.viewer;
  const copy: Stored<Copy> = { path, account, at: Date.now(), data, format: FORMAT };
  const groups = path === "/api/groups" ? new Set((data as unknown as GroupList).groups.map((g) => `/api/groups/${g.id}/state`)) : null;
  await transaction("readwrite", null, async (store) => {
    const now = await readSince(store);
    // Someone signed out while this was under way, or was removed from the group.
    if (since && now.copies !== since.copies) return null;
    const isGone = (c: Copy) => c.account !== account || (groups !== null && c.path !== path && !groups.has(c.path));
    const all = (await answer(store(COPIES).getAll())) as Copy[];
    if (all.some(isGone)) await deleteCopies(store, isGone);
    if (since && isInstalled()) store(COPIES).put(copy);
    return null;
  });
}

/** What was last loaded, for whoever is signed in. */
export async function readCopy<T>(path: string): Promise<Copy<T> | null> {
  if (!isInstalled() || !hasSession()) return null;
  return transaction<Copy<T> | null>("readonly", null, async (store) => {
    const copy = (await answer(store(COPIES).get(path))) as Stored<Copy<T>> | undefined;
    return copy?.format === FORMAT ? copy : null;
  });
}

/** Nobody is signed in any more, as far as this device knows. What's waiting stays, for when the same account is back. */
export async function dropCopies() {
  if (await transaction("readwrite", false, (store) => deleteCopies(store, () => true))) tell("signed out");
}

/** A group is gone, or whoever is signed in was removed from it. */
export async function dropGroupCopy(groupId: string) {
  await transaction("readwrite", null, async (store) => {
    await deleteCopies(store, (c) => c.path === `/api/groups/${groupId}/state`);
    const list = (await answer(store(COPIES).get("/api/groups"))) as Copy<GroupList> | undefined;
    if (list) store(COPIES).put({ ...list, data: { ...list.data, groups: list.data.groups.filter((g) => g.id !== groupId) } });
    return null;
  });
}

/** Someone signed out: delete everything, also what's waiting, and have the other tabs and windows start afresh. Returns whether that worked. */
export async function dropEverything(): Promise<boolean> {
  const done = await transaction("readwrite", false, async (store) => {
    const since = await readSince(store);
    store(COPIES).clear();
    store(WAITING).clear();
    store(SINCE).put({ copies: since.copies + 1, waiting: since.waiting + 1 }, "now");
    return true;
  });
  tell("signed out");
  return done;
}

const readable = (item: Stored<Waiting>) => item.format === FORMAT;
const allWaiting = async (store: Stores) => (await answer(store(WAITING).getAll())) as Stored<Waiting>[];

/** What this account has waiting, the first one added first. */
export function waitingOf(account: string): Promise<Waiting[]> {
  return transaction<Waiting[]>("readonly", [], async (store) => (await allWaiting(store)).filter((w) => w.account === account && readable(w)).sort((a, b) => a.at - b.at));
}

/** How many are waiting on this device, whoever added them. */
export const countWaiting = (): Promise<number> => transaction("readonly", 0, (store) => answer(store(WAITING).count()));

/**
 * Keep an expense until it can be sent, in place of the one with the id `instead` if that's given. Returns false if that didn't work, and only then is it not
 * kept. `since` is from before it was sent the first time.
 */
export async function keepWaiting(since: Since | null, item: Omit<Waiting, "version">, instead?: string): Promise<boolean> {
  if (!since) return false;
  const kept = await transaction("readwrite", false, async (store) => {
    if ((await readSince(store)).waiting !== since.waiting) return false;
    if (instead) store(WAITING).delete(instead);
    store(WAITING).put({ ...item, version: newId(), format: FORMAT } satisfies Stored<Waiting>);
    return true;
  });
  if (kept) {
    tell("waiting");
    // So that the system doesn't clear it when space gets tight. Browsers decide by themselves whether to.
    navigator.storage?.persist?.().catch(() => {});
  }
  return kept;
}

/** Change one that's waiting, or delete it with null, unless it was changed or deleted since it was read. Returns what it is now, or null if nothing was done. */
export async function changeWaiting({ id, version }: Waiting, change: Partial<Waiting> | null): Promise<Waiting | null> {
  const now = await transaction<Waiting | null>("readwrite", null, async (store) => {
    const item = (await answer(store(WAITING).get(id))) as Stored<Waiting> | undefined;
    if (item?.version !== version) return null;
    if (change) store(WAITING).put({ ...item, ...change });
    else store(WAITING).delete(id);
    return { ...item, ...change };
  });
  if (now) tell("waiting");
  return now;
}

/** Delete one that's waiting, whatever it is by now. */
export async function dropWaiting(id: string) {
  await transaction("readwrite", null, async (store) => {
    store(WAITING).delete(id);
    return null;
  });
  tell("waiting");
}

/** Delete all that are waiting, for a device that changes hands without their account being signed in. */
export async function dropAllWaiting() {
  await transaction("readwrite", null, async (store) => {
    store(WAITING).clear();
    return null;
  });
  tell("waiting");
}

type News = "signed out" | "waiting";
const listeners = new Set<(news: News) => void>();
let channel: BroadcastChannel | null = null;

/** Tell every tab and window. Of signing out only the others: whoever does it here goes on by itself. */
function tell(news: News) {
  connect()?.postMessage(news);
  if (news === "waiting") for (const listen of listeners) listen(news);
}

function connect() {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("splitwisely");
    channel.onmessage = ({ data }) => {
      for (const listen of listeners) listen(data);
    };
  }
  return channel;
}

/** Call `then` when that happens. */
export function onNews(news: News, then: () => void) {
  connect();
  const listen = (n: News) => n === news && then();
  listeners.add(listen);
  return () => {
    listeners.delete(listen);
  };
}

/** The cookies that a sign-in is in. The page can see them, and nothing but whether they're there is used here. */
const sessionCookies = () =>
  document.cookie
    .split("; ")
    .map((c) => c.split("=")[0])
    .filter((name) => /^sb-.+-auth-token(\.\d+)?$/.test(name));

/** Whether this browser still has a sign-in. It may have ended on the server, which only that can tell. */
export const hasSession = () => sessionCookies().length > 0;

/** Forget the sign-in without the server, which can't be reached. Returns false if the browser wouldn't. */
export function forgetSession(): boolean {
  for (const name of sessionCookies()) {
    // biome-ignore lint/suspicious/noDocumentCookie: Safari and Firefox got the Cookie Store API only lately
    document.cookie = `${name}=; path=/; max-age=0`;
  }
  return !hasSession();
}
