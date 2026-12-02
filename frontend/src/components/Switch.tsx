import { useId, type InputHTMLAttributes } from "react";

interface Props extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role"> {
  label: string;
  hint?: string;
}

/** A native checkbox exposed as a switch: space toggles it, its label is visible, and on/off shows as a word as well as position. */
export function Switch({ label, hint, id, checked, className = "", ...rest }: Props) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className={className}>
      <label htmlFor={inputId} className="inline-flex min-h-control cursor-pointer items-center gap-3 font-medium">
        <input id={inputId} type="checkbox" role="switch" checked={checked} aria-describedby={hint ? `${inputId}-hint` : undefined} className="peer sr-only" {...rest} />
        <span
          aria-hidden="true"
          className="relative h-6 w-11 shrink-0 rounded-full bg-control motion-safe:transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-disabled:opacity-50"
        >
          <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-surface shadow-card motion-safe:transition-transform ${checked ? "translate-x-5" : ""}`} />
        </span>
        {label}
        <span aria-hidden="true" className="text-sm font-normal text-ink-muted">
          {checked ? "On" : "Off"}
        </span>
      </label>
      {hint && (
        <p id={`${inputId}-hint`} className="mt-1 text-sm text-ink-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
