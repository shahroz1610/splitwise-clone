import type { Metadata } from "next";
import { Suspense } from "react";
import { JoinGroup } from "@/components/JoinGroup";
import { Loading } from "@/components/ui";

export const metadata: Metadata = { title: "Join a group — Splitwisely", robots: { index: false } };

export default function Page({ params }: PageProps<"/join/[code]">) {
  return (
    <Suspense fallback={<Loading />}>
      {params.then(({ code }) => (
        <JoinGroup key={code} code={code} />
      ))}
    </Suspense>
  );
}
