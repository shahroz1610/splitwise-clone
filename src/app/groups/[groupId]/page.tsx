import { Suspense } from "react";
import App from "@/components/App";
import { Loading } from "@/components/ui";

export default function Page({ params }: PageProps<"/groups/[groupId]">) {
  return (
    <Suspense fallback={<Loading />}>
      {params.then(({ groupId }) => (
        <App key={groupId} groupId={groupId} />
      ))}
    </Suspense>
  );
}
