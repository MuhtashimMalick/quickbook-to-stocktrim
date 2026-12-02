import { CircleCheck, CircleHelp, CircleSlash } from "lucide-react";
import type { CycleDetail } from "../../api/types";
import { TextLink } from "../../components/TextLink";
import { ICON_SIZE } from "../../lib/icons";
import { plural } from "../../lib/labels";
import { sentCount } from "./sent";

const LINE = "flex items-start gap-2 font-semibold";

/** The one line that answers "did this change anything in StockTrim?": yes, no, or not certain. */
export function WrittenLine({ cycle }: { cycle: CycleDetail }) {
  if (cycle.wrote_to_stocktrim === "yes") {
    const sent = sentCount(cycle.push_run);
    return (
      <p className={LINE}>
        <CircleCheck size={ICON_SIZE} aria-hidden="true" className="mt-1 shrink-0 text-success" />
        <span>{sent > 0 ? `${plural(sent, "record")} updated in StockTrim.` : "Changes were sent to StockTrim."}</span>
      </p>
    );
  }
  if (cycle.wrote_to_stocktrim === "unknown") {
    return (
      <p className={LINE}>
        <CircleHelp size={ICON_SIZE} aria-hidden="true" className="mt-1 shrink-0 text-warning" />
        <span>
          Some records may not have reached StockTrim. They will be tried again. If a later sync stops because StockTrim has records from somewhere else, contact support.{" "}
          {cycle.push_run_id && <TextLink to={`/entries?run=${cycle.push_run_id}&outcome=failed`}>See issues</TextLink>}
        </span>
      </p>
    );
  }
  return (
    <p className={LINE}>
      <CircleSlash size={ICON_SIZE} aria-hidden="true" className="mt-1 shrink-0 text-ink-muted" />
      <span>Nothing was changed in StockTrim.</span>
    </p>
  );
}
