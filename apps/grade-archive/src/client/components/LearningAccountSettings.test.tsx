import { renderWithToast as render } from "../test-render";
import { screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { LearningAccountSettings } from "./LearningAccountSettings";
import { useLearningSettings } from "../hooks/useLearningSettings";

function LearningForm() {
  const editor = useLearningSettings();
  return <LearningAccountSettings editor={editor} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("loads saved phone and saves only after explicit submit without exposing saved password", async () => {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) =>
    Response.json(
      url === "/api/session"
        ? { csrfToken: "x".repeat(64) }
        : init?.method
          ? { ok: true }
          : { saved: true, phone: "13800000000" },
    ),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<LearningForm />);
  await waitFor(() => expect(screen.getByLabelText("学习通手机号")).toHaveValue("13800000000"));
  const password = screen.getByLabelText("学习通密码");
  expect(password).toHaveValue("");
  fireEvent.change(password, { target: { value: "test-only" } });
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/login"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "显示学习通密码" }));
  expect(password).toHaveAttribute("type", "text");
  fireEvent.click(screen.getByRole("button", { name: "保存学习通账号" }));
  await waitFor(() => expect(password).toHaveValue(""));
  expect(screen.queryByText("账号已保存")).not.toBeInTheDocument();
  expect(password).toHaveValue("");
  const stored = localStorage.getItem("bjut:page:v1:learning:settings:")!;
  expect(JSON.parse(stored).data).toEqual({ root: "", saved: true });
  expect(stored).not.toContain("test-only");
  expect(stored).not.toContain("13800000000");
});
