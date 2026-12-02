import { CopyCommand } from "../../components/CopyCommand";
import { SupportDetails } from "../../components/SupportDetails";
import { cancelCommand, resumeCommand } from "./cli";

const COMMANDS = {
  resume: { label: "Send the remaining records", build: resumeCommand },
  cancel: { label: "Stop this update", build: cancelCommand },
} as const;

/** Resume and cancel are not offered in the browser: support finds the exact command here. */
export function SupportCommand({ action, runId }: { action: keyof typeof COMMANDS; runId: string }) {
  const c = COMMANDS[action];
  return (
    <SupportDetails>
      <CopyCommand command={c.build(runId)} label={c.label} />
    </SupportDetails>
  );
}
