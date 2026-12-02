import type { ReactNode } from "react";
import { SUPPORT_CONTACT } from "../lib/app";
import { Disclosure } from "./Disclosure";

/** The only place codes and commands appear: closed until someone helping with a problem opens it. */
export function SupportDetails({ children }: { children: ReactNode }) {
  return (
    <Disclosure variant="plain" summary="Details for support">
      <div className="space-y-3 text-ink">
        {SUPPORT_CONTACT && <p>Support: {SUPPORT_CONTACT}</p>}
        {children}
      </div>
    </Disclosure>
  );
}
