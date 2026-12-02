import { Ban, CircleAlert, CircleCheck, CircleHelp, CirclePause, CircleSlash, CircleX, Eye, History, LoaderCircle, SkipForward, TriangleAlert, type LucideIcon } from "lucide-react";

export type Status = "done" | "failed" | "skipped" | "excluded" | "running" | "aborted" | "dry-run" | "interrupted" | "cancelled" | "partial" | "past" | "unknown";

const success = "bg-success-soft text-success";
const danger = "bg-danger-soft text-danger";
const warning = "bg-warning-soft text-warning";
const info = "bg-info-soft text-info";
const neutral = "bg-neutral-soft text-neutral";
const violet = "bg-violet-soft text-violet";

// Full class strings so Tailwind can see them.
export const STATUS: Record<Status, { label: string; icon: LucideIcon; classes: string }> = {
  done: { label: "Done", icon: CircleCheck, classes: success },
  failed: { label: "Failed", icon: CircleX, classes: danger },
  skipped: { label: "Skipped", icon: SkipForward, classes: neutral },
  excluded: { label: "Left out", icon: Ban, classes: violet },
  running: { label: "Running", icon: LoaderCircle, classes: info },
  aborted: { label: "Stopped", icon: TriangleAlert, classes: warning },
  "dry-run": { label: "Preview", icon: Eye, classes: neutral },
  interrupted: { label: "Interrupted", icon: CirclePause, classes: warning },
  cancelled: { label: "Cancelled", icon: CircleSlash, classes: neutral },
  partial: { label: "Completed with issues", icon: CircleAlert, classes: warning },
  past: { label: "Done", icon: History, classes: neutral }, // a success that is no longer recent
  unknown: { label: "Unknown", icon: CircleHelp, classes: neutral },
};

export const STATUSES = Object.keys(STATUS) as Status[];
