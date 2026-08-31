import { afterEach, describe, expect, it, vi } from "vitest";

import { getNetworkStatus } from "./api";

describe("network status API", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("deduplicates simultaneous status checks during application startup", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      configured: true,
      state: "online",
      environment: "campus",
      ssid: "bjut_wifi",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);

    const [first, second] = await Promise.all([getNetworkStatus(), getNetworkStatus()]);

    expect(first).toEqual(second);
    expect(fetch).toHaveBeenCalledOnce();
  });
});
