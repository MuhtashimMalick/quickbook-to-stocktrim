import * as Radix from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { ICON_SIZE } from "../lib/icons";
import { ICON_BUTTON } from "./buttonClass";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** Element to focus after closing (Radix only restores focus to a Dialog.Trigger, and this dialog is opened from a plain button). */
  returnFocus?: () => HTMLElement | null;
  children: ReactNode;
}

/** A small centred confirm dialog (Radix: focus trap, Esc, focus returns to the trigger, labelled by its title). No motion: it appears at once. */
export function Dialog({ open, onOpenChange, title, description, returnFocus, children }: Props) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-30 bg-ink/30" />
        <Radix.Content
          {...(description ? {} : { "aria-describedby": undefined })}
          onCloseAutoFocus={(event) => {
            const target = returnFocus?.();
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
          className="fixed inset-x-4 top-1/2 z-40 mx-auto max-h-dvh max-w-md -translate-y-1/2 overflow-y-auto rounded-lg bg-surface p-5 shadow-overlay"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Radix.Title className="text-heading">{title}</Radix.Title>
              {description && <Radix.Description className="text-ink-muted">{description}</Radix.Description>}
            </div>
            <Radix.Close aria-label="Close" className={`${ICON_BUTTON} -mr-2 -mt-1.5`}>
              <X size={ICON_SIZE} aria-hidden="true" />
            </Radix.Close>
          </div>
          <div className="space-y-4">{children}</div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
