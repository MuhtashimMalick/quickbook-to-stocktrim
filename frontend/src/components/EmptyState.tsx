import { Inbox } from "lucide-react";
import type { ReactNode } from "react";

export function EmptyState({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
      <Inbox size={24} strokeWidth={1.5} aria-hidden="true" className="mb-2 text-ink-muted" />
      <p className="font-medium">{title}</p>
      {hint && <p className="text-ink-muted">{hint}</p>}
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}
