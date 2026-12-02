/** The shared look of text inputs and selects. */
export const controlClass = (invalid: boolean): string => `h-control w-full min-w-0 rounded-sm border bg-surface px-3 text-ink placeholder:text-ink-muted ${invalid ? "border-danger" : "border-control"}`;

export const LABEL = "mb-1 block text-sm font-medium";
