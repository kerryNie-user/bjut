import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { APP_REFRESH_EVENT } from "../startup";
import { useApiQuery } from "./useApiQuery";

describe("useApiQuery", () => {
  it("cancels obsolete reads on reload and on unmount", async () => {
    const reads: Array<{ signal: AbortSignal; resolve: (value: string) => void }> = [];
    const loader = (signal: AbortSignal) =>
      new Promise<string>(resolve => reads.push({ signal, resolve }));
    const { result, unmount } = renderHook(() => useApiQuery(loader));
    act(result.current.reload);
    expect(reads[0]!.signal.aborted).toBe(true);
    expect(reads[1]!.signal.aborted).toBe(false);
    await act(async () => {
      reads[1]!.resolve("current");
      reads[0]!.resolve("old");
    });
    expect(result.current.state).toEqual({ status: "success", data: "current" });
    act(result.current.reload);
    unmount();
    expect(reads[2]!.signal.aborted).toBe(true);
  });

  it("reloads visible data after the startup check completes", async () => {
    const loader = vi.fn(async () => loader.mock.calls.length);
    const { result } = renderHook(() => useApiQuery(loader));
    await waitFor(() => expect(result.current.state.status).toBe("success"));

    act(() => window.dispatchEvent(new Event(APP_REFRESH_EVENT)));

    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  });
});
