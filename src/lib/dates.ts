/** Whether it's a day that exists, as "2026-01-31". `Date.parse` alone turns 30 February into 2 March, which the database then refuses. */
export function isDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < "0001") return false;
  const time = Date.parse(v);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(v);
}

/** A day in the texts that the server writes, like "Jan 31, 2026". */
export const formatDay = (day: string) => new Date(day).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
