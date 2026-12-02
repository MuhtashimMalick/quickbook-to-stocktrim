import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ICON_SIZE } from "../lib/icons";

/** The rounded label: icon + words on a soft tint. `classes` sets the colour pair. */
export function Pill({ icon: Icon, classes, children }: { icon: LucideIcon; classes: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full py-0.5 pl-2 pr-2.5 text-sm font-medium ${classes}`}>
      <Icon size={ICON_SIZE} aria-hidden="true" />
      {children}
    </span>
  );
}
