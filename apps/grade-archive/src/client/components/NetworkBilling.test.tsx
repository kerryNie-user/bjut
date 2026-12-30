import { renderWithToast as render } from "../test-render";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getNetworkBilling } from "../api";
import { NetworkBilling } from "./NetworkBilling";

vi.mock("../api", async importOriginal => ({
  ...await importOriginal<typeof import("../api")>(), getNetworkBilling: vi.fn(),
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const checkedAt = "2026-12-16T09:00:00Z";
const bill = { checkedAt, source: "jfself" as const, balance: 0.0001 };

it("流量环保持只读，另列流量提醒和本人设备入口", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({
    ...bill, traffic: { used: "42996 MB", available: "39856 MB" },
    subscriptions: [
      { name: "校园网月套餐", price: "10 元/月", usage: "已用 3 GB", period: "2026-12-01 至 2026-12-31", status: "生效中" },
      { name: "默认套餐", status: "已预约", period: "2027-01-01 起生效", description: "按月计费，次月生效。" },
    ],
  });
  render(<NetworkBilling />);
  expect(await screen.findByText("0.0001")).toBeVisible();
  const card = screen.getByRole("region", { name: "网费与订阅" });
  expect(card.querySelector(".billing-ring")).toHaveTextContent(/已用\s*42996 MB\s*可用\s*39856 MB\s*网费余额 0\.0001 元/);
  expect(card).toHaveTextContent(/本月\s*校园网月套餐\s*下月\s*默认套餐/);
  expect(card).not.toHaveTextContent(/计费周期|变更时间|按月计费|202[67]-|10 元|已预约|来源|上次查询|JFSELF|3 GB/);
  expect(screen.getByRole("link", { name: "自助服务" })).toHaveAttribute("href", "https://jfself.bjut.edu.cn/");
  expect(card.querySelector(".billing-ring button")).toBeNull();
  expect(screen.getByRole("button", {name: "刷新网费与订阅"})).toBeEnabled();
  expect(screen.getByRole("button", {name: "修改套餐"})).toBeVisible();
  expect(screen.getByRole("button", {name: "流量提醒"})).toBeVisible();
  expect(screen.getByRole("button", {name: "已登录设备"})).toBeVisible();
  expect(getNetworkBilling).toHaveBeenCalledOnce();
});

it("兼容旧版流量文本，按同一单位计算圆环占比，未预约时不猜测套餐", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({
    ...bill, subscriptions: [{ name: "本月套餐", usage: "已用 1 GB · 可用 1024 MB", status: "生效中" }],
  });
  const { container } = render(<NetworkBilling />);
  expect(await screen.findByText("未预约")).toBeVisible();
  expect(container.querySelector(".billing-ring")).toHaveTextContent(/已用\s*1 GB\s*可用\s*1024 MB/);
  expect(container.querySelector("circle:last-child")).toHaveAttribute("stroke-dasharray", "37.5 100");
});

it("按北京日期识别下一个月，月底不跳过二月", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({
    ...bill, checkedAt: "2026-01-31T03:01:00Z",
    subscriptions: [{ name: "二月套餐", status: "已预约", period: "2026-02-01 起生效" }],
  });
  render(<NetworkBilling />);
  expect(await screen.findByText("二月套餐")).toBeVisible();
});

it("不把其他月份的预约错配给下月，未查到的余额也不当作零", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({
    ...bill, balance: null, checkedAt: "2026-12-31T17:15:00Z",
    subscriptions: [{ name: "一月套餐", status: "已预约", period: "2027-01-01 起生效" }],
  });
  render(<NetworkBilling />);
  expect(await screen.findByText("未预约")).toBeVisible();
  expect(screen.queryByText("一月套餐")).toBeNull();
  expect(screen.queryByText("0.00")).toBeNull();
});

it("MY 只返回零余额时，缺失的订阅和流量标为未知", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({ checkedAt, source: "my", balance: 0, subscriptions: null, notice: "未获取到订阅" });
  render(<NetworkBilling />);
  expect(await screen.findByText("0.00")).toBeVisible();
  expect(screen.getAllByText("暂未获取")).toHaveLength(2);
  expect(screen.getAllByText("—")).toHaveLength(2);
  expect(screen.queryByText("未预约")).toBeNull();
});

it("区分零流量与未查询成功的预约，避免不确定比例", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValue({
    ...bill, traffic: { used: "0 MB" }, notice: "暂时无法读取预约套餐",
    subscriptions: [{ name: "当月套餐", status: "生效中" }],
  });
  const { container } = render(<NetworkBilling />);
  expect(await screen.findByText("暂未获取")).toBeVisible();
  expect(container.querySelector(".billing-ring")).toHaveTextContent(/已用\s*0 MB\s*可用\s*—/);
  expect(container.querySelectorAll("circle")).toHaveLength(1);
});

it("查询失败仍可进入自助服务", async () => {
  vi.mocked(getNetworkBilling).mockRejectedValueOnce(new Error("link down"));
  render(<NetworkBilling />);
  expect(await screen.findByRole("alert")).toHaveTextContent("查询失败");
  expect(screen.getByRole("link", { name: "自助服务" })).toBeVisible();
});

it("部分刷新拿到零余额时，保留上次可用的流量与套餐", async () => {
  vi.mocked(getNetworkBilling).mockResolvedValueOnce({
    ...bill, traffic: { used: "12 GB", available: "3 GB" }, subscriptions: [{ status: "生效中", name: "本月套餐" }],
  }).mockResolvedValueOnce({ checkedAt, source: "my", balance: 0, subscriptions: null });
  const view = render(<NetworkBilling />);
  await screen.findByText("0.0001");
  view.unmount();
  sessionStorage.clear();
  render(<NetworkBilling />);
  expect(await screen.findByText("0.00")).toBeVisible();
  expect(screen.getByText("本月套餐")).toBeVisible();
  expect(screen.getByRole("region")).toHaveTextContent("12 GB");
});
