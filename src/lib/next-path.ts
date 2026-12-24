// Pages worth returning to after sign-in. An allowlist, so a crafted link can't turn sign-in into an open redirect.
const RETURNABLE = /^\/(join\/[0-9a-f]{32}|groups\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The path to land on after signing in: `value` if it's one of our own pages, otherwise the group list. */
export function safeNextPath(value: unknown): string {
  return typeof value === "string" && RETURNABLE.test(value) ? value : "/";
}
