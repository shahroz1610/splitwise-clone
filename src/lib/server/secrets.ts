import { createHmac, timingSafeEqual } from "node:crypto";

const digest = (s: string) => createHmac("sha256", "splitwise-clone:v1").update(s).digest();

/** Compare with a secret from the environment, in a time that says nothing about where they differ. Never matches if it isn't configured. */
export function secretMatches(input: string | null, secret: string | undefined): boolean {
  return Boolean(secret) && timingSafeEqual(digest(input ?? ""), digest(secret!));
}

/** The Authorization header Vercel sends with scheduled calls when CRON_SECRET is set. */
export function cronSecretMatches(header: string | null, secret: string | undefined): boolean {
  return Boolean(secret) && secretMatches(header, `Bearer ${secret}`);
}
