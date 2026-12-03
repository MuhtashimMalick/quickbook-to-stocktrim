/** The one place raw API values become words. Anything unknown falls back to readable sentence case. */
export function humanize(raw: string): string {
  const words = raw.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const lookup =
  (map: Record<string, string>) =>
  (raw: string): string =>
    map[raw] ?? humanize(raw);

/** Record types, push steps, read jobs and the QuickBooks tables of the overview. */
export const typeLabel = lookup({
  supplier: "Suppliers",
  suppliers: "Suppliers",
  product: "Products",
  products: "Products",
  bom: "Assemblies",
  bom_edge: "Assemblies",
  assemblies: "Assemblies",
  customer: "Customers",
  customers: "Customers",
  sales_order: "Sales orders",
  sales_orders: "Sales orders",
  sales_order_line: "Sales orders",
  purchase_order: "Purchase orders",
  purchase_orders: "Purchase orders",
  vendors: "Vendors",
  items: "Inventory items",
  other_items: "Other items",
  sites: "Sites",
  unit_of_measure_sets: "Units of measure",
  Vendor: "Vendors",
  Customer: "Customers",
  ItemInventory: "Inventory items",
  ItemInventoryAssembly: "Assemblies",
  ItemNonInventory: "Non-inventory items",
  ItemService: "Services",
  ItemOtherCharge: "Other charges",
  InventorySite: "Sites",
  ItemSites: "Stock by site",
  SalesOrder: "Sales orders",
  PurchaseOrder: "Purchase orders",
  UnitOfMeasureSet: "Units of measure",
});

/** Type labels of a list, without repeats ("bom" and "assemblies" read the same). */
export const typeList = (raw: readonly string[]): string => [...new Set(raw.map(typeLabel))].join(", ");

export const triggerLabel = lookup({ schedule: "Automatic", manual: "Manual" });
export const modeLabel = lookup({ initial: "First load", sync: "Changes only", stamp: "Baseline" });
export const countLabel = lookup({ done: "Sent", pending: "Waiting", queued: "Requested", reused: "Already requested", exclusions: "Left out" });
export const stockPolicyLabel = lookup({ as_is: "Sent as is" });

const REQUESTERS: Record<string, string> = { scheduler: "Automatic", "admin-cli": "Support", cli: "Support" };
/** Who asked for an update: a user name is shown as it is. */
export const requesterLabel = (raw: string): string => REQUESTERS[raw] ?? raw;

/** The API's target ("test @ host") as words. */
export function accountLabel(target: string): string {
  const [env, host] = target.split(" @ ");
  const account = env === "test" ? "Test account" : "Live account";
  return host ? `${account} (${host})` : account;
}

const AMOUNT = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const QUANTITY = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 5 });
/** Money without a currency sign: the API does not say which currency. */
export const amount = (v: number): string => AMOUNT.format(v);
export const quantity = (v: number): string => QUANTITY.format(v);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
