import { Suspense } from "react";
import App from "@/components/App";
import { ShellSkeleton } from "@/components/ShellSkeleton";

export default function Page({ params }: PageProps<"/groups/[groupId]">) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      {params.then(({ groupId }) => (
        <App key={groupId} groupId={groupId} />
      ))}
    </Suspense>
  );
}
