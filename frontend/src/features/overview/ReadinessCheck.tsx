import { ListChecks } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/Button";
import { Drawer } from "../../components/Drawer";
import { ICON_SIZE } from "../../lib/icons";
import { PreflightPanel } from "../operations/PreflightPanel";

export const READINESS_INTRO = "Checks your latest QuickBooks data and the connection to StockTrim, and shows what needs fixing. Nothing is changed.";

/** Opens the readiness check beside the overview. Opening it runs nothing: the check starts only from "Run check". */
export function ReadinessCheck({ disabled }: { disabled: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button ref={trigger} variant="secondary" disabled={disabled} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <ListChecks size={ICON_SIZE} aria-hidden="true" />
        Check readiness
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="Readiness check" description={READINESS_INTRO} returnFocus={() => trigger.current}>
        <PreflightPanel />
      </Drawer>
    </>
  );
}
