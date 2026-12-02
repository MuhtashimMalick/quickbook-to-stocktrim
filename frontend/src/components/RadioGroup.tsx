import { useId } from "react";
import { LABEL } from "./control";
import { SEGMENT_TRACK, segmentClass } from "./segment";

interface Option<T extends string | number> {
  value: T;
  label: string;
}

interface Props<T extends string | number> {
  legend: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** A segmented control built from native radios in a fieldset: arrow keys move, the legend names the group, and the checked one is raised. */
export function RadioGroup<T extends string | number>({ legend, options, value, onChange }: Props<T>) {
  const name = useId();
  return (
    <fieldset>
      <legend className={LABEL}>{legend}</legend>
      <div className={SEGMENT_TRACK}>
        {options.map((o) => (
          <label key={o.value} className="relative">
            <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} className="peer sr-only" />
            <span className={`${segmentClass(o.value === value)} peer-focus-visible:outline-2 peer-focus-visible:outline-accent`}>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
