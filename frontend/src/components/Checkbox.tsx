import type { InputHTMLAttributes } from "react";

/** A native checkbox with a 44 px target. `label` is its accessible name; the words it belongs to sit beside it. */
export function Checkbox({ label, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "aria-label"> & { label: string }) {
  return (
    <label className="flex size-row shrink-0 cursor-pointer items-center justify-center has-disabled:cursor-not-allowed">
      <input type="checkbox" aria-label={label} className="size-4 cursor-pointer accent-accent disabled:cursor-not-allowed" {...rest} />
    </label>
  );
}
