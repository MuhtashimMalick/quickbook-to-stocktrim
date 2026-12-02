import type { CycleOut, Overview } from "../../api/types";
import type { Status } from "../../components/StatusStamp";
import { stampFor, statusWord } from "../../lib/status";
import { formatRelative, formatRelativeSeconds } from "../../lib/time";
import { phaseTitle } from "../runs/ledger";

/** The API's catalog title for a running phase; the local map only covers a response without one. */
export const runningPhaseTitle = (r: { phase: string | null; phase_title?: string | null }): string => r.phase_title ?? phaseTitle(r.phase);

/** Web Connector contact age: recent under 15 minutes, late under 2 hours, silent after that. */
export const CONTACT_RECENT_SECONDS = 15 * 60;
export const CONTACT_SILENT_SECONDS = 2 * 60 * 60;
/** QuickBooks data (and a successful sync) is out of date when it is older than the schedule interval plus this grace. */
export const SNAPSHOT_GRACE_HOURS = 6;

export type ContactKind = "recent" | "late" | "silent" | "never";

export function classifyContact(ageSeconds: number | null): ContactKind {
  if (ageSeconds === null) return "never";
  if (ageSeconds < CONTACT_RECENT_SECONDS) return "recent";
  return ageSeconds < CONTACT_SILENT_SECONDS ? "late" : "silent";
}

export const agoText = (ageSeconds: number) => formatRelativeSeconds(-ageSeconds);

export function isSnapshotStale(syncedAt: string | null, everyDays: number, nowMs: number): boolean {
  if (!syncedAt) return true;
  const limit = (everyDays * 24 + SNAPSHOT_GRACE_HOURS) * 3_600_000;
  return nowMs - new Date(syncedAt).getTime() > limit;
}

export interface Context {
  now: number;
  /** The schedule interval, to tell whether the last good sync is still recent. */
  everyDays: number;
  /** Catalog title of a reason code. */
  reasonTitle: (code: string) => string;
}

export interface Headline {
  status: Status;
  /** The word on the status pill. */
  label: string;
  headline: string;
  detail: string;
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function lastSync(c: CycleOut, ctx: Context): Headline {
  const at = c.finished_at ?? c.started_at;
  const ago = formatRelative(at, ctx.now);
  const when = `Last sync ${ago}.`;
  const reason = c.reason ? sentence(ctx.reasonTitle(c.reason)) : "";
  const make = (headline: string, detail: string, label = statusWord(c.status)): Headline => ({ status: stampFor(c.status), label, headline, detail: detail.trim() });
  switch (c.status) {
    case "done":
      if (isSnapshotStale(at, ctx.everyDays, ctx.now)) return { status: "past", label: statusWord(c.status), headline: "Last sync finished", detail: `It finished ${ago}.` };
      return make("Up to date", when);
    case "dry_run_only":
      return make("Preview: nothing sent", `${reason} ${when}`);
    case "aborted":
      return make("Last sync stopped", `${reason} Nothing was sent. ${when}`);
    case "failed":
      return make("Last sync failed", `${reason} ${when}`);
    case "interrupted":
      return make("Last sync was interrupted", `The next sync starts fresh. ${when}`);
    case "done_with_failures":
      return make("Completed with issues", `${when} Open Issues to see what to fix.`);
    default:
      return make("Last sync ended", when);
  }
}

/** The one plain headline at the top of the overview. */
export function overviewStatus(o: Overview, ctx: Omit<Context, "everyDays">): Headline {
  if (!o.database) return { status: "unknown", label: "Unavailable", headline: "Status unavailable", detail: "Sync details are temporarily unavailable." };
  const running = o.running_cycle ?? o.running_push;
  if (running) {
    const started = `Started ${formatRelative(running.since, ctx.now)}.`;
    if (running.phase === "waiting_for_web_connector") {
      const age = o.last_qbwc_contact_age_seconds;
      const last = age === null ? "QuickBooks hasn't connected yet." : `QuickBooks last connected ${agoText(age)}.`;
      return { status: "running", label: "Waiting", headline: "Waiting for QuickBooks", detail: `${last} The sync continues the next time Web Connector connects from your QuickBooks computer.` };
    }
    const headline = o.running_cycle ? "Syncing now" : "Updating StockTrim";
    return { status: "running", label: "Running", headline, detail: `${sentence(runningPhaseTitle(running) || "Starting")} ${started}` };
  }
  if (!o.last_cycle) return { status: "unknown", label: "Not run yet", headline: "No syncs yet", detail: "Your first sync will show up here." };
  return lastSync(o.last_cycle, { ...ctx, everyDays: o.scheduler.every_days });
}

/** When the next automatic sync is due, in words. */
export function nextSyncText(o: Overview, weekdayTime: (iso: string) => string): string {
  if (!o.scheduler.enabled) return "Automatic syncs are turned off.";
  if (!o.scheduler.schedule_enabled) return "Automatic syncs are paused.";
  return o.scheduler.next_run_at ? `Next sync ${weekdayTime(o.scheduler.next_run_at)}.` : "No sync is scheduled.";
}
