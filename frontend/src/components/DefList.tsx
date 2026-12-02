import type { ReactNode } from "react";

/** Facts about one thing: each term above its value, in a grid that fills the width. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">{children}</dl>;
}

export function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-ink-muted">{term}</dt>
      <dd className="break-words font-medium">{children}</dd>
    </div>
  );
}

/** A read-only definition list: term and value side by side from the sm breakpoint up, stacked on a phone. */
export function DefList({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-line">{children}</dl>;
}

export function Def({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-5 sm:gap-4">
      <dt className="text-ink-muted sm:col-span-2">{term}</dt>
      <dd className="min-w-0 break-words sm:col-span-3">{children}</dd>
    </div>
  );
}
