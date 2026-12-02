import { Copy } from "lucide-react";
import { useCopy } from "../lib/clipboard";
import { ICON_SIZE } from "../lib/icons";
import { Button } from "./Button";

/** A command for support to run (the web app does not offer the action), with a copy button. */
export function CopyCommand({ command, label }: { command: string; label: string }) {
  const { copied, copy } = useCopy(); // clipboard blocked: the command stays selectable above
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto rounded-sm bg-subtle p-3 font-mono text-xs">
        <code>{command}</code>
      </pre>
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={() => void copy(command)}>
          <Copy size={ICON_SIZE} aria-hidden="true" />
          Copy command
        </Button>
        <span role="status" className="text-sm text-ink-muted">
          {copied ? "Copied" : ""}
        </span>
      </div>
    </div>
  );
}
