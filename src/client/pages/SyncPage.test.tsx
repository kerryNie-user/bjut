import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SyncPage } from "./SyncPage";

describe("SyncPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the latest sync failure visible", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{
      id: 1,
      startedAt: "2026-07-11 08:30:00",
      finishedAt: "2026-07-11 08:30:02",
      status: "failed",
      fetchedCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      errorCode: "PARSER_CHANGED",
      errorMessage: "成绩字段发生变化",
    }]), { status: 200, headers: { "content-type": "application/json" } })));

    render(<SyncPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("PARSER_CHANGED");
    expect(screen.getByRole("alert")).toHaveTextContent("成绩字段发生变化");
  });
});
