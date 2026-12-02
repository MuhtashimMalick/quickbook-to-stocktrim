import type { ReactNode } from "react";

/** The card: white, softly edged, with an optional title row and actions beside it. */
export function Panel({ title, actions, children, className = "" }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-lg border border-line bg-surface p-5 shadow-card ${className}`}>
      {title && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-heading">{title}</h2>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}
