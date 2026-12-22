import type { ReactNode } from "react";
import { Disclosure } from "./Disclosure";

/** The only place codes appear: closed until someone wants them. */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  return (
    <Disclosure variant="plain" summary="Technical details">
      <div className="space-y-3 text-ink">{children}</div>
    </Disclosure>
  );
}
