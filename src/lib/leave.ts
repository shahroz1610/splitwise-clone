let agreed = false;

/** Go to another page, after someone agreed to lose what isn't saved: nothing asks about that again. */
export function leaveFor(url: string) {
  // A link with a # to this very page only scrolls, and the next time someone leaves is another matter. Without one, the page loads again.
  const [page, part] = new URL(url, window.location.href).href.split("#");
  agreed = part === undefined || page !== window.location.href.split("#")[0];
  window.location.assign(url);
}

/** Load this page again from scratch, because what's on it is no longer for whoever is here: nothing asks whether to leave it. */
export function reloadPage() {
  agreed = true;
  window.location.reload();
}

/** For `beforeunload`: whether someone agreed to leave just now. */
export function hasAgreedToLeave() {
  const answer = agreed;
  agreed = false;
  return answer;
}
