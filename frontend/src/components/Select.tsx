import { ChevronDown } from "lucide-react";
import { useId, type SelectHTMLAttributes } from "react";
import { ICON_SIZE } from "../lib/icons";
import { controlClass, LABEL } from "./control";
import { describe, FieldMessages } from "./FieldMessages";

interface Props extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hint?: string;
  error?: string;
}

/** Visible label + native select (keyboard and screen-reader friendly by default) with our own chevron. `className` sizes the wrapper. */
export function Select({ label, id, hint, error, className = "", children, ...rest }: Props) {
  const auto = useId();
  const selectId = id ?? auto;
  return (
    <div className={className}>
      <label htmlFor={selectId} className={LABEL}>
        {label}
      </label>
      <div className="relative">
        <select id={selectId} className={`${controlClass(Boolean(error))} cursor-pointer appearance-none truncate pr-9`} {...describe(selectId, hint, error)} {...rest}>
          {children}
        </select>
        <ChevronDown size={ICON_SIZE} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted" />
      </div>
      <FieldMessages id={selectId} hint={hint} error={error} />
    </div>
  );
}
