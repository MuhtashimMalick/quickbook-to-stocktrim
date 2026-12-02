/** What a sync will do with StockTrim, in plain words. On the live account automatic sending needs its own switch. */
export function writesSentence(writesEnabled: boolean, environment: string, allowProduction: boolean, host?: string | null): string {
  if (!writesEnabled) return "Sending is paused, so this sync checks everything but won't change StockTrim.";
  if (environment === "production" && !allowProduction)
    return "Automatic sending to your StockTrim account isn't turned on yet, so this sync checks everything but won't change StockTrim.";
  return `If every safety check passes, this sync updates your StockTrim${environment === "test" ? " test" : ""} account${host ? ` (${host})` : ""}.`;
}
