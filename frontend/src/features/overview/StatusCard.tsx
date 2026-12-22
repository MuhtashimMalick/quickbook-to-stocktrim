import { CalendarClock, CirclePause, CloudOff, Power } from "lucide-react";
import { useState } from "react";
import type { Overview } from "../../api/types";
import { ErrorState } from "../../components/ErrorState";
import { Notice } from "../../components/Notice";
import { StatusStamp } from "../../components/StatusStamp";
import { TextLink } from "../../components/TextLink";
import { ICON_SIZE } from "../../lib/icons";
import { useNow } from "../../lib/live";
import { useFormatters } from "../../lib/useFormatters";
import { useReasonTitle } from "../runs/api";
import { useSettings } from "../settings/useSettings";
import { RunningProgress } from "./panels";
import { ReadinessCheck } from "./ReadinessCheck";
import { nextSyncText, overviewStatus } from "./status";
import { SyncNowButton } from "./SyncNow";

/** The answer to "is everything all right?": one headline, what to do next, and the two actions. */
export function StatusCard({ overview }: { overview: Overview }) {
  const settings = useSettings();
  const reasonTitle = useReasonTitle();
  const now = useNow();
  const f = useFormatters();
  const [refused, setRefused] = useState(false);
  const switchedOff = refused || !overview.scheduler.enabled;
  const { status, label, headline, detail } = overviewStatus(overview, { now, reasonTitle });

  return (
    <section aria-label="Status" className="rounded-lg border border-line bg-surface shadow-card">
      <div className="space-y-5 p-5 sm:p-6">
        <div className="flex flex-col gap-5 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-2">
            <StatusStamp status={status} label={label} />
            <h2 className="text-display">{headline}</h2>
            <p className="max-w-prose text-ink-muted">{detail}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <SyncNowButton overview={overview} switchedOff={switchedOff} onRefused={() => setRefused(true)} />
            <ReadinessCheck disabled={Boolean(overview.running_cycle ?? overview.running_push)} />
          </div>
        </div>
        <RunningProgress overview={overview} />
        {!overview.database && (
          <Notice tone="warn" icon={CloudOff} title="Some information is unavailable">
            <p>Sync details can't be loaded right now. This usually clears within a few minutes. Reload the page later.</p>
          </Notice>
        )}
        {switchedOff && (
          <Notice tone="neutral" icon={Power} title="Syncing is turned off">
            <p>It's switched on in the server settings, not on this site.</p>
          </Notice>
        )}
        {settings.data && !settings.data.stocktrim_writes_enabled && (
          <Notice tone="warn" icon={CirclePause} title="Sending to StockTrim is paused">
            <p>Syncs check your data but don't change anything in StockTrim. Sending is switched on in the server settings.</p>
          </Notice>
        )}
        {settings.isError && !settings.data && <ErrorState message="Couldn't load settings." onRetry={() => void settings.refetch()} />}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-lg border-t border-line bg-canvas px-5 py-3 sm:px-6">
        <p className="flex items-center gap-2">
          <CalendarClock size={ICON_SIZE} aria-hidden="true" className="shrink-0 text-ink-muted" />
          {nextSyncText(overview, f.weekdayTime)}
        </p>
        <TextLink to="/settings">Change schedule</TextLink>
      </div>
    </section>
  );
}
