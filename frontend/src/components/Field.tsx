import { useId, type InputHTMLAttributes } from "react";
import { controlClass, LABEL } from "./control";
import { describe, FieldMessages } from "./FieldMessages";

interface Props extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
  error?: string;
}

/** Visible label + input; never a placeholder-only label. Optional helper text and inline error. */
export function Field({ label, id, hint, error, className = "", ...rest }: Props) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div>
      <label htmlFor={inputId} className={LABEL}>
        {label}
      </label>
      <input
        id={inputId}
        className={`${controlClass(Boolean(error))} ${className}`}
        {...describe(inputId, hint, error)}
        {...rest}
      />
      <FieldMessages id={inputId} hint={hint} error={error} />
    </div>
  );
}
