const VARIANTS = {
  primary: "bg-accent text-accent-ink border-accent hover:bg-accent-hover hover:border-accent-hover",
  secondary: "bg-surface text-ink border-line-strong shadow-card hover:bg-subtle",
  ghost: "border-transparent text-accent hover:bg-accent-soft",
} as const;

export type ButtonVariant = keyof typeof VARIANTS;

export const buttonClass = (variant: ButtonVariant = "primary", className = ""): string =>
  `inline-flex h-control cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-sm border px-4 font-medium motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${className}`;

/** The square, quiet button around a single icon (close, copy). */
export const ICON_BUTTON = "inline-flex size-control shrink-0 cursor-pointer items-center justify-center rounded-sm text-ink-muted motion-safe:transition-colors hover:bg-subtle hover:text-ink";
