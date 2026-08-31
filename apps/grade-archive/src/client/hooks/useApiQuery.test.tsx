import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { APP_REFRESH_EVENT } from "../startup";
import { useApiQuery } from "./useApiQuery";

describe("useApiQuery", () => {
  it("reloads visible data after the startup check completes", async () => {
    const loader = vi.fn(async () => loader.mock.calls.length);
    const { result } = renderHook(() => useApiQuery(loader));
    await waitFor(() => expect(result.current.state.status).toBe("success"));

    act(() => window.dispatchEvent(new Event(APP_REFRESH_EVENT)));

    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  });
});
