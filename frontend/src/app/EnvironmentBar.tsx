import { CirclePause, FlaskConical } from "lucide-react";
import { Pill } from "../components/Pill";
import { useEnvironment } from "../features/settings/useEnvironment";
import { useSettings } from "../features/settings/useSettings";

/** Only what differs from normal use is shown: a test account, or sending switched off. A live account that sends shows nothing. */
export function StatusPills() {
  const test = useEnvironment() === "test";
  const paused = useSettings().data?.stocktrim_writes_enabled === false;
  return (
    <>
      {test && (
        <Pill icon={FlaskConical} classes="bg-neutral-soft text-neutral">
          Test account
        </Pill>
      )}
      {paused && (
        <Pill icon={CirclePause} classes="bg-warning-soft text-warning">
          Sending paused
        </Pill>
      )}
    </>
  );
}
