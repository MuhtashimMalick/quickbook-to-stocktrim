import type { ReactNode } from "react";

/** SKUs, QuickBooks IDs and technical codes only: IBM Plex Mono. */
export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono tabular-nums ${className}`}>{children}</span>;
}
