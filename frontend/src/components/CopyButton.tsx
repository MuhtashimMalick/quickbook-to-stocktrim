import { Check, Copy } from "lucide-react";
import { useCopy } from "../lib/clipboard";
import { ICON_SIZE } from "../lib/icons";
import { ICON_BUTTON } from "./buttonClass";

/** Small icon button that copies `value`; `label` names what is copied ("Copy item"). Announces "Copied" politely. */
export function CopyButton({ value, label }: { value: string; label: string }) {
  const { copied, copy } = useCopy();
  return (
    <>
      <button type="button" aria-label={label} title={label} onClick={() => void copy(value)} className={ICON_BUTTON}>
        {copied ? <Check size={ICON_SIZE} aria-hidden="true" /> : <Copy size={ICON_SIZE} aria-hidden="true" />}
      </button>
      <span role="status" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}
