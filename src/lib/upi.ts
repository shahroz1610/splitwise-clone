import { centsToInput } from "./money";

// Where someone gets paid with UPI, like "anna@bank". The part behind the @ has no dot, unlike in an email address. Nothing that's allowed here means
// anything in a link. The database has the same rule, see upi_ids in supabase/schema.sql.
const UPI_ID = /^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]+$/;
export const MAX_UPI_ID = 100;

export const isUpiId = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_UPI_ID && UPI_ID.test(value);

/** What's wrong with an ID someone typed, or null. */
export function upiIdError(value: string): string | null {
  if (isUpiId(value)) return null;
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return "That looks like an email address. A UPI ID has no dot after the @, like name@bank.";
  if (/^[+\d\s-]+$/.test(value)) return "That's only a number. The whole UPI ID is needed, like name@bank. Your UPI app shows it in your profile.";
  return "That doesn't look like a UPI ID. It's like name@bank: letters, digits, dots, hyphens and underscores, and an @.";
}

/** What most banks allow for one payment, in cents. Some allow less, so it's only mentioned. */
export const USUAL_LIMIT = 1_00_000_00;
/** What UPI apps allow between people for a code that's opened from a picture and not scanned, in cents: NPCI's circular OC-76C of April 2025. */
export const PICTURE_LIMIT = 2_000_00;

/** As much of a text as a payment can carry: letters, digits and simple punctuation, up to 50 characters. Some apps refuse anything else. */
const plain = (text: string) =>
  [
    ...text
      .toWellFormed()
      .normalize("NFC")
      .replace(/[^\p{L}\p{M}\p{N}.-]+/gu, " ")
      .trim(),
  ]
    .slice(0, 50)
    .join("")
    .trim();

/**
 * A payment for a UPI app to fill in, by the rules of NPCI's linking specification 1.6: as a link, or for the QR code. Null unless the ID is valid and there's an amount.
 */
export function upiLink({ upiId, name, cents, note }: { upiId: string; name: string; cents: number; note: string }): string | null {
  if (!isUpiId(upiId) || !Number.isSafeInteger(cents) || cents <= 0) return null;
  const params = [
    ["pa", upiId],
    ["pn", plain(name) || upiId],
    ["am", centsToInput(cents)],
    ["cu", "INR"],
    ["tn", plain(note)],
  ];
  // Not URLSearchParams, which writes a space as "+": the specification wants "%20". It has the @ as it is, which is fine in a query.
  const encode = (value: string) => encodeURIComponent(value).replaceAll("%40", "@");
  return `upi://pay?${params.flatMap(([key, value]) => (value ? [`${key}=${encode(value)}`] : [])).join("&")}`;
}
