import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TimeField } from "./TimeField";

afterEach(cleanup);

function setup() {
  const save = vi.fn();
  function Demo() {
    const [time, setTime] = useState("08:30");
    return <label>每日同步时间<TimeField value={time} onChange={next => { setTime(next); save(next); }} /></label>;
  }
  render(<Demo />);
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "每日同步时间" });
  return { input, save };
}

it("输入四位数字或粘贴 HH:mm，不打开系统时间选择器", () => {
  const { input, save } = setup();
  expect(input).toHaveAttribute("type", "text");
  for (const value of ["0", "07", "074", "07:40"]) fireEvent.change(input, { target: { value } });
  expect(save).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith("07:40");
  fireEvent.change(input, { target: { value: "1639" } });
  expect(input).toHaveValue("16:39");
  fireEvent.change(input, { target: { value: "22:59" } });
  expect(save).toHaveBeenLastCalledWith("22:59");
});

it("格式错误或未写完的时间不发送，退出编辑后恢复最近有效值", () => {
  const { input, save } = setup();
  for (const value of ["25:00", "23:60", "12:", ""]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
    expect(input).toHaveValue("08:30");
  }
  expect(save).not.toHaveBeenCalled();
});

it("光标所在段可以用上下方向键调整小时或分钟", async () => {
  const { input } = setup();
  input.setSelectionRange(0, 2);
  fireEvent.keyDown(input, { key: "ArrowUp" });
  await Promise.resolve();
  expect(input).toHaveValue("09:30");
  input.setSelectionRange(3, 5);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await Promise.resolve();
  expect(input).toHaveValue("09:29");
});
