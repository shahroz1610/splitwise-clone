/** Several changes often come together, and are loaded in one go. */
const TOGETHER_MS = 300;
/** How long something that's being saved here can hold up loading: once it's saved, the group is loaded anyway. */
const SAVING_MS = 3000;
/** How long to wait for an answer that's still to come. With less, loads that are only slow would keep putting each other aside. */
const ANSWER_MS = 30_000;

/** One time that the group is loaded, whatever it's for. */
export interface Load {
  /** By `performance.now()`. */
  startedAt: number;
  /** Until there's an answer, or it failed. */
  isUnderWay: boolean;
}

/**
 * Decides when to load a group again after hearing that it changed. Whatever was loaded since then has the change already: only what's asked for afterwards is sure to.
 * `latest` is the last load that anything began.
 */
export function liveReload({ reload, latest, isSaving }: { reload: () => Promise<unknown>; latest: () => Load; isSaving: () => boolean }) {
  let heardAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wait = () => (timer ??= setTimeout(act, TOGETHER_MS));

  function act() {
    timer = undefined;
    const now = performance.now();
    const { startedAt, isUnderWay } = latest();
    if (startedAt > heardAt) return;
    // One load at a time. Another one would put it aside, and with changes that keep coming, or when it's slow, nothing would ever be shown.
    if ((isSaving() && now - heardAt < SAVING_MS) || (isUnderWay && now - startedAt < ANSWER_MS)) wait();
    else void reload();
  }

  return {
    changed() {
      heardAt = performance.now();
      wait();
    },
    stop: () => clearTimeout(timer),
  };
}
