import type { ReactNode } from "react";
import { Skeleton } from "./ui";

/** The columns, each still loading. `rail` is next to the page, if there's room. */
function Shell({ children, rail }: { children: ReactNode; rail: ReactNode }) {
  return (
    <div role="status" aria-label="Loading" className="ui-shell" data-rail>
      <div className="hidden px-6 pt-6 lg:block">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="mt-6 h-10" />
        <Skeleton className="mt-2 h-14" />
        <Skeleton className="mt-2 h-14" />
      </div>
      <div className="mx-auto min-h-dvh w-full max-w-[40rem] px-4 pt-[max(0.75rem,env(safe-area-inset-top))] lg:max-w-none lg:px-6 lg:pt-5">{children}</div>
      <div className="hidden py-5 pr-6 lg:block">
        <div className="ui-card p-5">{rail}</div>
      </div>
    </div>
  );
}

function LeadSkeleton({ className }: { className?: string }) {
  return (
    <div className={className}>
      <Skeleton className="h-4 w-28" />
      <Skeleton className="mt-2 h-10 w-44" />
      <Skeleton className="mt-3 h-4 w-60 max-w-full" />
    </div>
  );
}

function List({ rows, className, children }: { rows: string[]; className: string; children?: ReactNode }) {
  return (
    <div className={`ui-card ${className}`}>
      {rows.map((row) => (
        <div key={row} className="flex min-h-16 items-center gap-3 border-rule px-4 py-2.5 not-first:border-t-2">
          {children}
          <div className="flex-1">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="mt-2 h-3 w-3/5" />
          </div>
          <Skeleton className="h-5 w-16" />
        </div>
      ))}
    </div>
  );
}

/** A group that's still loading, in the shape it will have. */
export function ShellSkeleton() {
  return (
    <Shell rail={<LeadSkeleton />}>
      <div className="flex items-center justify-between">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-9 w-9 rounded-full lg:w-56 lg:rounded-control" />
      </div>
      <Skeleton className="mt-7 h-10 w-full max-w-96 rounded-tray max-lg:hidden" />
      <LeadSkeleton className="mt-6 lg:hidden" />
      <div className="mt-6 flex gap-2">
        <Skeleton className="h-11 flex-1" />
        <Skeleton className="h-11 w-20" />
        <Skeleton className="h-11 w-28" />
      </div>
      <List rows={["a", "b", "c", "d", "e"]} className="mt-12">
        <Skeleton className="h-9 w-7" />
        <Skeleton className="h-9 w-9" />
      </List>
    </Shell>
  );
}

/** The same for the page with all groups. */
export function GroupsSkeleton() {
  return (
    <Shell rail={<LeadSkeleton />}>
      <div className="flex items-center justify-between">
        <Skeleton className="h-9 w-36" />
        <Skeleton className="h-9 w-9 rounded-full lg:w-32 lg:rounded-control" />
      </div>
      <LeadSkeleton className="mt-6 lg:hidden" />
      <List rows={["a", "b", "c"]} className="mt-6" />
    </Shell>
  );
}
