import { Pill } from "./Pill";
import { STATUS, type Status } from "./statusMeta";

export type { Status };

/** Status pill: icon + word + colour, never colour alone. `label` swaps the word (for example "Connected"). */
export function StatusStamp({ status, label }: { status: Status; label?: string }) {
  const { label: defaultLabel, icon, classes } = STATUS[status];
  return (
    <Pill icon={icon} classes={classes}>
      {label ?? defaultLabel}
    </Pill>
  );
}
