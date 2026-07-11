import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SettingsPage } from "./SettingsPage";

describe("SettingsPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never renders the stored password", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      username: "student",
      hasPassword: true,
      syncTime: "08:30",
      baseUrl: "https://jwglxt.bjut.edu.cn/",
    }), { status: 200, headers: { "content-type": "application/json" } })));

    render(<SettingsPage />);

    await waitFor(() => expect(screen.getByLabelText("教务账号")).toHaveValue("student"));
    expect(screen.getByLabelText("教务密码")).toHaveValue("");
    expect(screen.queryByDisplayValue("secret")).not.toBeInTheDocument();
  });
});
