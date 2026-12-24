let agreed = false;

/** Go to another page, after someone agreed to lose what isn't saved: nothing asks about that again. */
export function leaveFor(url: string) {
  // What's on this very page doesn't unload it, and the next time someone leaves is another matter.
  const page = (href: string) => new URL(href, window.location.href).href.split("#")[0];
  agreed = page(url) !== page("");
  window.location.assign(url);
}

/** For `beforeunload`: whether someone agreed to leave just now. */
export function hasAgreedToLeave() {
  const answer = agreed;
  agreed = false;
  return answer;
}
