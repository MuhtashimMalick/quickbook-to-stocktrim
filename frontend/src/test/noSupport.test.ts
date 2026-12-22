import { describe, expect, it } from "vitest";

// The client takes no support service: no visible text may mention support, and no server command may reach the browser.
const sources = import.meta.glob(["../**/*.{ts,tsx,css}", "!../**/*.test.{ts,tsx}", "!../test/**", "!../api/schema.d.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const RULES: [string, RegExp][] = [
  ["the word support", /support(?!edValuesOf)/i],
  ["a docker command", /docker compose/],
  ["the server CLI", /app\.cli/],
];

describe("no support wording", () => {
  it("scans the app sources", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(40);
  });

  it.each(RULES)("no %s in the app sources", (_name, pattern) => {
    expect(Object.entries(sources).filter(([, text]) => pattern.test(text)).map(([file]) => file)).toEqual([]);
  });
});
