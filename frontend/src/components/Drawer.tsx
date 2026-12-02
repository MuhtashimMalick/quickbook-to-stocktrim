import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { ICON_SIZE } from "../lib/icons";
import { useDrawerMotion } from "../lib/motion";
import { ICON_BUTTON } from "./buttonClass";

interface Props {
  open: boolean;
  /** Called once the exit motion has finished (immediately with reduced motion). */
  onClose: () => void;
  title: string;
  description: string;
  /** Element to focus after closing (Radix otherwise restores the element focused before it opened). */
  returnFocus?: () => HTMLElement | null;
  children: ReactNode;
}

interface LayerProps extends Omit<Props, "open"> {
  closing: boolean;
}

function Layer({ closing, onClose, title, description, returnFocus, children }: LayerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  useDrawerMotion(panel, overlay, closing, onClose);
  return (
    <>
      <Dialog.Overlay ref={overlay} className="fixed inset-0 z-30 bg-ink/30" />
      <Dialog.Content
        ref={panel}
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.();
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
        className="fixed inset-y-0 right-0 z-40 flex w-full max-w-drawer flex-col overflow-y-auto bg-surface shadow-overlay sm:rounded-l-lg"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5">
          <div className="min-w-0">
            <Dialog.Title className="text-heading">{title}</Dialog.Title>
            <Dialog.Description className="text-ink-muted">{description}</Dialog.Description>
          </div>
          <Dialog.Close
            aria-label="Close"
            className={`${ICON_BUTTON} -mr-2 -mt-1.5`}
          >
            <X size={ICON_SIZE} aria-hidden="true" />
          </Dialog.Close>
        </div>
        <div className="flex-1 p-5">{children}</div>
      </Dialog.Content>
    </>
  );
}

/** A right-side dialog (Radix: focus trap, Esc, labelled by its title). It stays mounted while its exit motion runs. */
export function Drawer({ open, ...rest }: Props) {
  const [closing, setClosing] = useState(false);
  if (!open && closing) setClosing(false); // closed from outside (browser Back): the next opening starts fresh
  const finish = () => {
    setClosing(false);
    rest.onClose();
  };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && setClosing(true)}>
      <Dialog.Portal>
        <Layer {...rest} onClose={finish} closing={closing} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
