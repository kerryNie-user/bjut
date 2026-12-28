import { Action, ToastProvider, useToast } from "./ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

function Trigger() {
  const { notify } = useToast();
  return (
    <button
      type="button"
      onClick={() => notify({ kind: "error", message: "无法访问教务系统：fetch failed" })}
    >
      触发
    </button>
  );
}

describe("ToastProvider", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("展开后能阅读完整消息和执行操作，收起后继续计时", () => {
    vi.useFakeTimers();
    vi.stubGlobal("innerWidth", 240);
    const run = vi.fn();
    function Burst() {
      const { notify } = useToast();
      return (
        <Action
          onClick={() => {
            notify({ kind: "success", message: "下载完成" });
            notify({ kind: "info", message: "还有两门课有新资料", action: { label: "查看详情", run } });
          }}
        >
          显示消息
        </Action>
      );
    }
    render(
      <ToastProvider>
        <Burst />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "显示消息" }));
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.click(screen.getByRole("button", { name: "更多通知（1 条）" }));
    act(() => vi.advanceTimersByTime(7000));
    expect(screen.getByRole("region", { name: "更多通知" })).toHaveTextContent("还有两门课有新资料");
    expect(screen.getByText("下载完成")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看详情" }));
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole("region", { name: "更多通知" })).toBeNull();
    act(() => vi.advanceTimersByTime(3100));
    expect(screen.queryByText("下载完成")).toBeNull();
  });

  it("窗口收窄时，在浏览器绘制前把放不下的消息收进更多通知", () => {
    vi.stubGlobal("innerWidth", 820);
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    const trigger = screen.getByRole("button", { name: "触发" });
    for (let i = 0; i < 3; i++) fireEvent.click(trigger);
    expect(screen.getAllByRole("alert")).toHaveLength(3);
    act(() => {
      vi.stubGlobal("innerWidth", 320);
      window.dispatchEvent(new Event("resize"));
      // A later render would leave the previous cards on screen for a frame.
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getByRole("button", { name: "更多通知（2 条）" })).toBeVisible();
    });
  });

  it("shows operation feedback as a floating toast and hides it automatically", () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "触发" }));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("toast", "error");
    expect(alert).toHaveTextContent("无法访问教务系统：fetch failed");

    act(() => vi.advanceTimersByTime(4200));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
