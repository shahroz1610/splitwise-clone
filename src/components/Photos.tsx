"use client";

import { Camera, ChevronLeft, ChevronRight, ImagePlus, Trash2, X } from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MAX_PHOTOS, type NewPhoto, newPhoto } from "@/lib/photos";
import { NoAnswer } from "@/lib/request";
import { scalePhoto } from "@/lib/scale-photo";
import { Section } from "./Details";
import { useCloseGuard, useGroup } from "./store";
import { Button, cx, ErrorText } from "./ui";

type Api = ReturnType<typeof useGroup>["api"];

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");
const count = (n: number) => (n === 1 ? "1 photo" : `${n} photos`);

/** The photos that didn't make it, or may not have, and what to say about it. */
interface Uploaded {
  failed: NewPhoto[];
  error: string | null;
}
const NOTHING_FAILED: Uploaded = { failed: [], error: null };

/** Upload photos one after the other. */
export async function uploadPhotos(api: Api, expenseId: string, photos: NewPhoto[]): Promise<Uploaded> {
  const failed: NewPhoto[] = [];
  let reason = "";
  let isUnsure = false;
  for (const photo of photos) {
    try {
      await api("PUT", `/expenses/${expenseId}/photos/${photo.id}`, photo.blob);
    } catch (err) {
      failed.push(photo);
      const isLost = err instanceof NoAnswer && err.isUnsure;
      reason = isLost ? "There was no answer. Try again once you're online: nothing will be there twice." : message(err);
      isUnsure ||= isLost;
    }
  }
  return { failed, error: failed.length ? `${count(failed.length)} ${isUnsure ? "may not have been" : "couldn't be"} added. ${reason}` : null };
}

/**
 * Buttons to take or choose photos. `onAdd` gets them made smaller, ready to upload, and at most `room` of them. What couldn't be added is
 * said here until the next try, so keep this mounted while they're uploading, with `paused` to leave out the buttons.
 */
export function AddPhotos({
  room,
  onAdd,
  onPreparing,
  disabled,
  paused,
}: {
  room: number;
  onAdd: (photos: NewPhoto[]) => void;
  onPreparing?: (preparing: boolean) => void;
  disabled?: boolean;
  paused?: boolean;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const chosen = [...(e.target.files ?? [])];
    // So that choosing the same one again counts as a change.
    e.target.value = "";
    if (!chosen.length) return;
    setError(null);
    setPreparing(true);
    onPreparing?.(true);
    const problems = chosen.length > room ? [`An expense can have up to ${MAX_PHOTOS} photos, so ${count(chosen.length - room)} had to be left out.`] : [];
    const ready: NewPhoto[] = [];
    // One at a time: a few big photos at once can be too much for a phone.
    for (const file of chosen.slice(0, room)) {
      try {
        ready.push(newPhoto(await scalePhoto(file)));
      } catch (err) {
        problems.push(message(err));
      }
    }
    setPreparing(false);
    onPreparing?.(false);
    setError(problems.join(" ") || null);
    if (ready.length) onAdd(ready);
  }

  const off = disabled || preparing;
  return (
    <div className="space-y-2">
      <input ref={camera} type="file" accept="image/*" capture="environment" onChange={pick} hidden aria-label="Take a photo" />
      <input ref={library} type="file" accept="image/*,.heic,.heif" multiple onChange={pick} hidden aria-label="Choose photos" />
      {paused ? null : room > 0 ? (
        <div className="flex flex-wrap gap-2">
          {/* Without a touch screen there's hardly ever a camera behind this, only the same list of files. */}
          <Button type="button" className="hidden pointer-coarse:inline-flex" onClick={() => camera.current?.click()} disabled={off}>
            <Camera size={18} aria-hidden /> Take photo
          </Button>
          <Button type="button" onClick={() => library.current?.click()} disabled={off}>
            <ImagePlus size={18} aria-hidden /> {preparing ? "Preparing…" : "Add photos"}
          </Button>
        </div>
      ) : (
        <p className="text-small text-muted">That&apos;s the most photos an expense can have.</p>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export const thumbnail = "h-18 w-18 rounded-control border border-border bg-subtle object-cover";

/** Photos that are still only in this browser, each with an `action` under it if there is one. */
export function PendingPhotos({ photos, onRemove, action }: { photos: NewPhoto[]; onRemove?: (photo: NewPhoto) => void; action?: (photo: NewPhoto, index: number) => ReactNode }) {
  if (!photos.length) return null;
  return (
    <ul className={cx("flex flex-wrap gap-4", onRemove && "pt-2")}>
      {photos.map((photo, i) => (
        <li key={photo.id} className="relative space-y-1.5">
          <LocalImage blob={photo.blob} alt={`New photo ${i + 1}`} />
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(photo)}
              // Larger than what's drawn, for fingers.
              className="group absolute -top-4 -right-4 flex h-11 w-11 touch-manipulation items-center justify-center rounded-full"
              aria-label={`Leave out new photo ${i + 1}`}
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full border border-field bg-surface text-fg transition-colors group-hover:bg-subtle">
                <X size={16} aria-hidden />
              </span>
            </button>
          )}
          {action?.(photo, i)}
        </li>
      ))}
    </ul>
  );
}

function LocalImage({ blob, alt }: { blob: Blob; alt: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(blob);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  // biome-ignore lint/performance/noImgElement: it's not on a server
  return <img ref={image} alt={alt} className={thumbnail} />;
}

/** The photos of an expense: look at them, add and remove some. */
export function ExpensePhotos({ expenseId, description }: { expenseId: string; description: string }) {
  const { groupId, state, api } = useGroup();
  const ids = state!.photos[expenseId] ?? [];
  const [preparing, setPreparing] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [result, setResult] = useState(NOTHING_FAILED);
  const [open, setOpen] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const { failed, error } = result;
  useCloseGuard(() => {
    if (preparing || uploading) return "Photos are still being added. Close this anyway? Any that can't be added will be lost.";
    return failed.length ? `Close this without adding the ${failed.length === 1 ? "photo? It" : "photos? They"} will be lost.` : null;
  });

  async function upload(photos: NewPhoto[]) {
    setUploading(photos.length);
    setResult(NOTHING_FAILED);
    setResult(await uploadPhotos(api, expenseId, photos));
    setUploading(0);
  }

  /** Back to the photo that was on screen last, which may not be the one it was opened with, or may be gone. */
  function close(last: string | null) {
    flushSync(() => setOpen(null));
    (section.current?.querySelector<HTMLElement>(`[data-photo="${last}"]`) ?? section.current)?.focus();
  }

  const source = (id: string) => `/api/groups/${groupId}/expenses/${expenseId}/photos/${id}`;
  return (
    <Section title="Photos" ref={section} tabIndex={-1} className="space-y-3">
      {ids.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {ids.map((id, i) => (
            <li key={id}>
              <button
                type="button"
                data-photo={id}
                onClick={() => setOpen(id)}
                aria-label={`Open photo ${i + 1} of ${ids.length}`}
                className="block touch-manipulation rounded-control"
              >
                {/* biome-ignore lint/performance/noImgElement: only this browser's session can load it, not the image optimizer */}
                <img src={source(id)} alt="" loading="lazy" className={thumbnail} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {uploading > 0 && (
        <p className="text-muted" role="status">
          Adding {count(uploading)}…
        </p>
      )}
      {failed.length > 0 && (
        <div className="space-y-3">
          <PendingPhotos photos={failed} />
          <ErrorText>{error}</ErrorText>
          <div className="flex gap-2">
            <Button onClick={() => upload(failed)}>Try again</Button>
            <Button variant="ghost" onClick={() => setResult(NOTHING_FAILED)}>
              Leave out
            </Button>
          </div>
        </div>
      )}
      <AddPhotos room={MAX_PHOTOS - ids.length} onAdd={upload} onPreparing={setPreparing} paused={uploading > 0 || failed.length > 0} />
      {open && (
        <PhotoViewer
          ids={ids}
          first={open}
          source={source}
          alt={(n) => `Photo ${n} of ${ids.length} of “${description}”`}
          remove={(id) => api("DELETE", `/expenses/${expenseId}/photos/${id}`)}
          onClose={close}
        />
      )}
    </Section>
  );
}

function PhotoViewer({
  ids,
  first,
  source,
  alt,
  remove,
  onClose,
}: {
  ids: string[];
  first: string;
  source: (id: string) => string;
  alt: (n: number) => string;
  remove: (id: string) => Promise<unknown>;
  onClose: (last: string | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [id, setId] = useState(first);
  const [broken, setBroken] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // -1 if someone else has just removed it.
  const index = ids.indexOf(id);

  // The browser's own full-screen layer keeps the keyboard and screen readers inside.
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function show(next: string | undefined) {
    if (!next || busy) return;
    setId(next);
    setConfirming(false);
    setError(null);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") show(ids[index - 1]);
    else if (e.key === "ArrowRight") show(ids[index + 1]);
    else if (e.key === "Escape") {
      // The dialog below this one listens for it too.
      e.stopPropagation();
      e.preventDefault();
      onClose(id);
    }
  };
  const latestOnKey = useRef(onKey);
  useEffect(() => {
    latestOnKey.current = onKey;
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => latestOnKey.current(e);
    window.addEventListener("keydown", listen, { capture: true });
    return () => window.removeEventListener("keydown", listen, { capture: true });
  }, []);

  async function confirmRemove() {
    setBusy(true);
    setError(null);
    const next = ids[index + 1] ?? ids[index - 1];
    try {
      await remove(id);
      // Closed in the meantime: the focus is somewhere else by now, and another photo may be open.
      if (!dialog.current) return;
      if (!next) return onClose(null);
      setId(next);
      setConfirming(false);
      // The button that had it is gone.
      closeButton.current?.focus();
    } catch (err) {
      setError(message(err));
    }
    setBusy(false);
  }

  const round =
    "flex h-11 w-11 touch-manipulation items-center justify-center rounded-full bg-[#f0f1f5]/12 transition-colors hover:bg-[#f0f1f5]/24 disabled:opacity-30 focus-visible:outline-[#f0f1f5]";
  return (
    <dialog
      ref={dialog}
      aria-label="Photo"
      onCancel={(e) => {
        // The Back button of a phone.
        e.preventDefault();
        onClose(id);
      }}
      // Dark in both themes, so that only the photo is bright.
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-screen max-w-none flex-col bg-[#041720] text-[#f0f1f5]"
    >
      <div className="flex items-center gap-2 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        <button ref={closeButton} type="button" onClick={() => onClose(id)} className={round} aria-label="Close photo">
          <X size={20} />
        </button>
        <span className="flex-1 text-center text-sm tabular" aria-live="polite">
          {index >= 0 && `${index + 1} of ${ids.length}`}
        </span>
        <button type="button" onClick={() => setConfirming(true)} disabled={confirming || index < 0} className={round} aria-label="Remove photo">
          <Trash2 size={18} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-2">
        {index < 0 ? (
          <p>This photo was removed.</p>
        ) : broken === id ? (
          <p>This photo couldn&apos;t be loaded.</p>
        ) : (
          // biome-ignore lint/performance/noImgElement: only this browser's session can load it, not the image optimizer
          <img key={id} src={source(id)} alt={alt(index + 1)} onError={() => setBroken(id)} className="max-h-full max-w-full object-contain" />
        )}
      </div>
      <div className="px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {error && (
          <div className="mx-auto mb-3 max-w-sm">
            <ErrorText>{error}</ErrorText>
          </div>
        )}
        {confirming ? (
          <div className="mx-auto max-w-sm rounded-card bg-surface p-4 text-fg">
            <p className="font-semibold">Remove this photo for good?</p>
            <div className="mt-3 flex gap-3">
              <Button className="flex-1" onClick={() => setConfirming(false)} disabled={busy}>
                Keep
              </Button>
              <Button className="flex-1" variant="primary" onClick={confirmRemove} disabled={busy}>
                Remove
              </Button>
            </div>
          </div>
        ) : (
          ids.length > 1 && (
            <div className="flex justify-center gap-4">
              <button type="button" onClick={() => show(ids[index - 1])} disabled={index <= 0} className={round} aria-label="Previous photo">
                <ChevronLeft size={22} />
              </button>
              <button type="button" onClick={() => show(ids[index + 1])} disabled={index === ids.length - 1} className={round} aria-label="Next photo">
                <ChevronRight size={22} />
              </button>
            </div>
          )
        )}
      </div>
    </dialog>
  );
}
