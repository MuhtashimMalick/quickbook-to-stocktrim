import { CircleAlert } from "lucide-react";
import { Notice } from "../../components/Notice";
import { TextLink } from "../../components/TextLink";
import { plural } from "../../lib/labels";
import { usePoLinks } from "./api";

/** On Issues: purchase orders that didn't reach QuickBooks (cancelled and deliberately deleted ones aren't problems). */
export function PoFailureNote() {
  const failed = usePoLinks().data?.links.filter((l) => l.status === "failed" && l.error_code !== "po_cancelled" && l.error_code !== "po_deleted").length;
  if (!failed) return null;
  return (
    <Notice tone="warn" icon={CircleAlert} title={`${plural(failed, "purchase order")} didn't reach QuickBooks`}>
      <p>
        <TextLink to="/purchase-orders">See why on Purchase orders</TextLink>
      </p>
    </Notice>
  );
}
