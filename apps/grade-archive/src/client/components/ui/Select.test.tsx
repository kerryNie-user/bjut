import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Select } from "./Select";

const options = [1, 2, 3].map(week => ({ value: String(week), label: `第 ${week} 周` }));

afterEach(cleanup);

function setup() {
  const props = { "aria-label": "教学周", value: "2", options, onChange: vi.fn() };
  const view = render(<Select {...props} />);
  const button = screen.getByRole("combobox", { name: "教学周" });
  return { ...view, props, button };
}

it("自绘弹层脱离表格滚动区，选中后把值传给调用方并保留焦点", () => {
  const { button, props, container } = setup();
  expect(container.querySelector("select")).toBeNull();
  expect(button).toHaveTextContent("第 2 周");
  fireEvent.click(button);
  const list = screen.getByRole("listbox");
  expect(container).not.toContainElement(list);
  expect(button).toHaveAttribute("aria-controls", list.id);
  expect(screen.getByRole("option", { selected: true })).toHaveTextContent("第 2 周");
  fireEvent.click(screen.getByRole("option", { name: "第 3 周" }));
  expect(props.onChange).toHaveBeenCalledWith("3");
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("方向键移动高亮，Home 和 End 跳至边界，仅确认时提交", () => {
  const { button, props } = setup();
  const key = (key: string) => fireEvent.keyDown(button, { key });
  const highlighted = () => document.getElementById(button.getAttribute("aria-activedescendant")!);
  button.focus();
  key("Enter");
  expect(highlighted()).toHaveTextContent("第 2 周");
  key("ArrowDown");
  expect(highlighted()).toHaveTextContent("第 3 周");
  key("Home");
  expect(highlighted()).toHaveTextContent("第 1 周");
  key("End"); key("ArrowUp"); key("ArrowUp");
  expect(highlighted()).toHaveTextContent("第 1 周");
  expect(props.onChange).not.toHaveBeenCalled();
  key(" ");
  expect(props.onChange).toHaveBeenCalledWith("1");
  expect(button).toHaveFocus();
});

it("Esc、Tab、点击外部和设置禁用后都收起菜单，不更新当前值", () => {
  const { button, props, rerender } = setup();
  for (const dismiss of [
    () => fireEvent.keyDown(button, { key: "Escape" }),
    () => fireEvent.keyDown(button, { key: "Tab" }),
    () => fireEvent.pointerDown(document.body),
    () => rerender(<Select {...props} disabled />),
  ]) {
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeVisible();
    dismiss();
    expect(screen.queryByRole("listbox")).toBeNull();
  }
  expect(button).toBeDisabled();
  expect(props.onChange).not.toHaveBeenCalled();
});

it("工具栏位于右下角时弹层向上展开，水平位置限制在视口内", () => {
  const { button } = setup();
  const { innerWidth: w, innerHeight: h } = window;
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(w - 80, h - 40, 75, 38));
  fireEvent.click(button);
  const list = screen.getByRole("listbox");
  Object.defineProperties(list, {
    scrollHeight: { value: 200 }, offsetHeight: { value: 200 }, offsetWidth: { value: 160 },
  });
  fireEvent(window, new Event("resize"));
  expect(parseFloat(list.style.top) + 200).toBeLessThan(h - 40);
  expect(parseFloat(list.style.left) + 160).toBeLessThan(w);
});

it("再次点击触发器收起列表，按下鼠标时不抢走焦点", () => {
  const { button, props } = setup();
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(fireEvent.mouseDown(button)).toBe(false);
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(props.onChange).not.toHaveBeenCalled();
});
