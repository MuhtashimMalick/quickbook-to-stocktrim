import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusStamp } from "./StatusStamp";
import { STATUSES } from "./statusMeta";

describe("StatusStamp", () => {
  it.each(STATUSES)("renders an icon and a word for %s", (status) => {
    const { container } = render(<StatusStamp status={status} />);
    expect(container.querySelector("svg")).toBeInTheDocument();
    expect(container.textContent?.trim().length).toBeGreaterThan(0);
  });

  it("covers all twelve statuses in plain words", () => {
    expect(STATUSES).toHaveLength(12);
    render(
      <>
        <StatusStamp status="dry-run" />
        <StatusStamp status="excluded" />
        <StatusStamp status="aborted" />
        <StatusStamp status="partial" />
      </>,
    );
    for (const word of ["Preview", "Left out", "Stopped", "Completed with issues"]) expect(screen.getByText(word)).toBeInTheDocument();
  });
});
