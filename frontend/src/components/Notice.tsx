import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ICON_SIZE } from "../lib/icons";

const TONES = {
  info: { box: "bg-info-soft", icon: "text-info" },
  warn: { box: "bg-warning-soft", icon: "text-warning" },
  neutral: { box: "bg-neutral-soft", icon: "text-neutral" },
} as const;

/** A calm call-out: icon + a short title + text on a soft tint. Failures use ErrorState instead. */
export function Notice({ tone, icon: Icon, title, children }: { tone: keyof typeof TONES; icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className={`flex items-start gap-3 rounded-md px-4 py-3 ${TONES[tone].box}`}>
      <Icon size={ICON_SIZE} aria-hidden="true" className={`mt-1 shrink-0 ${TONES[tone].icon}`} />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold">{title}</p>
        {children}
      </div>
    </div>
  );
}
