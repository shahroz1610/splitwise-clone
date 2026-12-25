import type { Metadata } from "next";
import { PickPage } from "@/components/PickPage";

// The same for every link: the server doesn't get to see what's behind the #, so neither do the previews in chat apps.
const title = "Pick what you had — Splitwisely";
const description = "Someone shared a bill with you. Open it to pick what you had.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page() {
  return <PickPage />;
}
