import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./ToastProvider";

function Trigger() {
  const { notify } = useToast();
  return <button type="button" onClick={() => notify({ kind: "error", message: "无法访问教务系统：fetch failed" })}>触发</button>;
}

describe("ToastProvider", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("shows operation feedback as a floating toast and hides it automatically", () => {
    vi.useFakeTimers();
    render(<ToastProvider><Trigger /></ToastProvider>);

    fireEvent.click(screen.getByRole("button", { name: "触发" }));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("toast", "error");
    expect(alert).toHaveTextContent("无法访问教务系统：fetch failed");

    act(() => vi.advanceTimersByTime(4200));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
