import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { ICON_SIZE } from "../lib/icons";

const VARIANTS = {
  card: { box: "rounded-lg border border-line bg-surface shadow-card", head: "min-h-row px-5 py-3 text-heading", body: "border-t border-line p-5" },
  plain: { box: "", head: "min-h-control text-sm font-medium text-ink-muted hover:text-ink", body: "pt-2" },
} as const;

/** Native <details>: closed by default, keyboard and screen-reader friendly without script. */
export function Disclosure({ summary, variant = "card", children }: { summary: string; variant?: keyof typeof VARIANTS; children: ReactNode }) {
  const v = VARIANTS[variant];
  return (
    <details className={`min-w-0 ${v.box}`}>
      <summary className={`flex cursor-pointer list-none items-center gap-2 rounded-sm ${v.head}`}>
        <ChevronRight size={ICON_SIZE} aria-hidden="true" className="disclosure-chevron shrink-0 text-ink-muted motion-safe:transition-transform" />
        {summary}
      </summary>
      <div className={v.body}>{children}</div>
    </details>
  );
}
