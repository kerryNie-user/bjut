import {
  copyText,
  Button,
  ControlLabel,
  Dialog,
  Disclosure,
  DisclosureTitle,
  Form,
  IconButton,
  Input,
  useQueryNotice,
  useToast,
} from "./ui";
import { PlanDialog } from "./PlanDialog";
import { CreditCard, Bell, Copy, MonitorSmartphone, Pause, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { campusRequest, networkStatusSchema, type NetworkStatus } from "../api";
import { useCachedResource } from "../hooks/useCachedResource";
import { acceptNetworkUpdate, useNetworkStatus } from "../hooks/useNetworkStatus";
import { pageCache } from "../page-cache";

const localTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function useNetworkSetting(path: "pause" | "traffic") {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { begin } = useToast();
  async function save(body: object, success: string) {
    if (busy) return false;
    setBusy(true);
    setError("");
    const finish = begin("network-" + path, "正在保存网络设置");
    try {
      const data = await campusRequest("/api/network/" + path, body, networkStatusSchema);
      acceptNetworkUpdate(data);
      finish(success);
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "设置未保存，请重试";
      setError(message);
      finish({ kind: "error", message });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { save, busy, error };
}

export function PauseButton({ network }: { network: NetworkStatus }) {
  const { save, busy } = useNetworkSetting("pause");
  const paused = !!network.pause;
  const Icon = paused ? Play : Pause;
  return (
    <Button
      disabled={busy}
      aria-busy={busy}
      onClick={() =>
        void save(
          { scope: network.pause?.scope ?? "all", minutes: paused ? 0 : null },
          paused ? "已恢复自动联网" : "已暂停自动联网",
        )
      }
    >
      <Icon size={14} aria-hidden="true" />
      {paused ? "恢复自动联网" : "暂停自动联网"}
    </Button>
  );
}

const suggestions: Record<string, [string, string]> = {
  dns_failed: ["校园域名解析失败", "确认已连接校园网，检查校园域名是否使用校内 DNS。"],
  portal_timeout: ["认证服务超时", "检查当前 Wi-Fi 的连通性，稍后重试认证。"],
  credential_rejected: ["账号或密码被拒绝", "请在设置里核对校园网账号和密码后再登录。"],
  account_suffix_mismatch: ["宿舍账号后缀不匹配", "请检查账号后缀与宿舍运营商是否一致。"],
  portal_not_found: ["未发现校园认证入口", "连接校园或宿舍 Wi-Fi 后再检查。"],
  setup_required: ["尚未配置凭据", "请先在设置里保存校园网账号和密码。"],
  portal_busy: ["认证服务繁忙", "稍后再刷新认证状态。"],
  request_failed: ["无法连接认证服务", "请确认当前网络可访问认证入口，再重试。"],
  portal_http: ["认证服务返回错误", "请在浏览器打开认证入口查看服务状态。"],
  verification_failed: ["联网复核未通过", "请在认证入口确认登录状态。"],
  portal_format: ["无法识别认证页", "请打开认证入口确认是否需要额外操作。"],
};

export function NetworkDiagnostic({
  network,
  failure,
}: {
  network: NetworkStatus;
  failure: { code: string; message: string } | null;
}) {
  const { notify } = useToast();
  const issue = network.error
    ? { code: network.errorCode, message: network.error }
    : network.lastLoginError
      ? { code: network.lastLoginCode, message: network.lastLoginError }
      : network.state === "online"
        ? null
        : failure;
  if (!issue || network.authenticating) return null;
  const known = issue.code && Object.hasOwn(suggestions, issue.code) ? suggestions[issue.code] : null;
  const [title, advice] = known ?? ["认证未完成", "请检查认证入口返回的信息后重试。"];
  // Copy only these enumerated fields. The original gateway text stays on this screen.
  const report = [
    "BJUT 校园网络",
    title,
    known ? issue.code : "未分类",
    network.environment,
    network.state,
    network.wifiConnected === true
      ? "Wi-Fi 已连接"
      : network.wifiConnected === false
        ? "Wi-Fi 未连接"
        : "连接状态未知",
    advice,
  ].join("\n");
  return (
    <div className="network-diagnostic">
      <strong>{known ? title : issue.message}</strong> {advice}
      <Disclosure>
        <DisclosureTitle>诊断详情</DisclosureTitle>
        <div>
          <span>{issue.message}</span>
          <Button
            onClick={() =>
              void copyText(report).then(
                () => notify({ kind: "success", message: "已复制诊断，不含设备与账号信息" }),
                () => notify({ kind: "error", message: "复制失败，请手动选择诊断内容" }),
              )
            }
          >
            <Copy size={14} />
            复制诊断
          </Button>
        </div>
      </Disclosure>
    </div>
  );
}

const savedMac = z.string().regex(/^••:••:••:••:[0-9a-f]{2}:[0-9a-f]{2}$/i);
const savedIp = z.string().regex(/^(?:•••\.•••\.•••\.\d{1,3}|••••::••••:[0-9a-f]{4})$/i);
const ipv6Address = z.ipv6().regex(/^[0-9a-f:.]+$/i);
const devicesSchema = z.object({
  checkedAt: z.string().datetime({ offset: true }),
  devices: z.array(
    z.object({
      key: z.string().optional(),
      since: z.string(),
      mac: z.union([z.mac(), savedMac]).nullable(),
      address: z.union([z.ipv4(), ipv6Address, savedIp]).nullable(),
      ipv6: ipv6Address.nullish(),
      usageMb: z.number().nonnegative().nullable(),
    }),
  ),
});
// Keep the live identifiers in this dialog only. The existing offline snapshot
// stores the same short suffixes as earlier releases, never a full address.
function addressSuffix(ip: string | null) {
  if (!ip) return null;
  if (ip.includes(".")) return "•••.•••.•••." + ip.slice(ip.lastIndexOf(".") + 1);
  return "••••::••••:" + ip.slice(ip.lastIndexOf(":") + 1).padStart(4, "0");
}
const devicesCache = pageCache<z.infer<typeof devicesSchema>>(
  "online-devices",
  devicesSchema.transform(({ checkedAt, devices }) => ({
    checkedAt,
    devices: devices.map(({ since, mac, address, usageMb }) => ({
      since,
      mac: mac && "••:••:••:••:" + mac.slice(-5),
      address: addressSuffix(address),
      usageMb,
    })),
  })),
  "network",
);

function Devices({ close }: { close: () => void }) {
  const { data, loading, error, reload } = useCachedResource(devicesCache, "", (force) =>
    campusRequest("/api/network/devices", force ? { refresh: true } : {}, devicesSchema), true, undefined, "Devices",
  );
  const { begin } = useToast();
  const [chosen, select] = useState<string>();
  const [busy, setBusy] = useState(false);
  const current = data?.devices.find(d => chosen && d.key === chosen);
  const refresh = useQueryNotice("devices", loading, "正在查询已登录设备",
    error && data ? "刷新失败，显示上次查询结果" : error);
  async function disconnect(key: string) {
    if (busy || loading || error) return;
    setBusy(true);
    const finish = begin("disconnect", "正在断开设备");
    try {
      await campusRequest("/api/network/devices/disconnect", { key, confirm: true }, z.object({ disconnected: z.literal(true) }));
      finish("设备已下线");
    } catch (cause) {
      finish({ kind: "error", message: cause instanceof Error ? cause.message : "请刷新设备列表" });
    } finally {
      select(undefined);
      setBusy(false);
      reload();
    }
  }
  if (current && chosen) return <Dialog title="确认下线设备" close={() => { if (!busy) select(undefined); }}>
    <div className="plan-review">
      <strong>{current.mac ?? current.address}</strong>
      <p>{current.address}　{current.since} 登录</p>
      <p className="plan-warning">该设备会断开校园网。如果选择的是本机，当前连接也会中断。</p>
      <div className="confirm-actions">
        <Button disabled={busy} onClick={() => select(undefined)}>取消</Button>
        <Button variant="primary" busy={busy} onClick={() => void disconnect(chosen)}>确认下线</Button>
      </div>
    </div>
  </Dialog>;
  return (
    <Dialog title="已登录设备" close={close}>
      <div className="devices-heading">
        <span>校园网自助服务{data && " · " + localTime.format(new Date(data.checkedAt))}</span>
        <IconButton aria-label="刷新设备" disabled={loading} onClick={() => refresh(reload, "已更新设备列表")}>
          <RefreshCw size={15} className={loading ? "spin" : ""} />
        </IconButton>
      </div>
      {data?.devices.length === 0 && <p>没有在线设备</p>}
      {data?.devices.map((device, i) => (
        <div className="sheet-row device-row" key={i}>
          <div className="device-address">
            {device.mac && <span>MAC</span>}
            <strong>{device.mac ?? "设备 " + (i + 1)}</strong>
          </div>
          {[device.address, device.ipv6].map(
            (ip, index) =>
              ip && (
                <div className="device-address" key={index}>
                  <span>{ip.includes(":") ? "IPv6" : "IPv4"}</span>
                  <span>
                    {ip.split(/(?<=:)/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]))}
                  </span>
                </div>
              ),
          )}
          {device.key && <Button className="device-cut" disabled={loading || !!error} onClick={() => select(device.key)}>下线</Button>}
          <small>{device.since} 登录</small>
          <span>
            {device.usageMb == null
              ? "用量未知"
              : device.usageMb >= 1024
                ? (device.usageMb / 1024).toFixed(2) + " GB"
                : device.usageMb.toFixed(1) + " MB"}
          </span>
        </div>
      ))}
    </Dialog>
  );
}

function TrafficSettings({ network, close }: { network: NetworkStatus | undefined; close: () => void }) {
  const monitor = network?.trafficMonitor;
  const [amount, setAmount] = useState(String(monitor?.threshold || 500));
  const { save, busy, error } = useNetworkSetting("traffic");
  const update = async (threshold: number) => {
    if (await save({ threshold }, threshold ? "流量提醒已开启" : "已关闭流量提醒")) close();
  };
  return (
    <Dialog title="流量提醒" close={close}>
      <Form
        className="net-traffic"
        onSubmit={(e) => {
          e.preventDefault();
          void update(Number(amount));
        }}
      >
        <p>校园或宿舍网认证后，统计本机 Wi-Fi 收发的总量。达到阈值时仅提醒，保持联网。</p>
        <ControlLabel>
          1 分钟内达到
          <Input
            type="number"
            min="1"
            max="1000000"
            step="1"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="流量提醒阈值"
          />
          MiB
        </ControlLabel>
        <p>本机计数含局域网流量，月度用量以自助服务为准。</p>
        {error && <p className="net-message">{error}</p>}
        <div>
          {!!monitor?.threshold && (
            <Button disabled={busy} onClick={() => void update(0)}>
              关闭提醒
            </Button>
          )}
          <Button type="submit" variant="primary" busy={busy}>
            {monitor?.threshold ? "保存阈值" : "开启提醒"}
          </Button>
        </div>
      </Form>
    </Dialog>
  );
}

export function NetworkTools({ refresh, busy }: { refresh?: () => void; busy?: boolean } = {}) {
  const { state } = useNetworkStatus();
  const network = state.status === "success" ? state.data : undefined;
  const monitor = network?.trafficMonitor;
  const [panel, setPanel] = useState<"traffic" | "devices" | "plans" | null>(null);
  const close = () => setPanel(null);
  const status = !monitor?.threshold
    ? ""
    : monitor.unavailable
      ? "暂时无法读取 Wi-Fi 计数"
      : monitor.mib != null && monitor.seconds != null
        ? `近 ${monitor.seconds} 秒 · ${monitor.mib} MiB`
        : network?.verification !== "portal" || network.state !== "online"
          ? "等待校园网认证"
          : "正在采样…";
  return (
    <div className="network-tools">
      <Button aria-label="流量提醒" onClick={() => setPanel("traffic")}>
        <Bell size={15} />
        流量提醒{monitor?.threshold ? " · " + monitor.threshold + " MiB" : ""}
      </Button>
      <small>{status}</small>
      {refresh && <Button disabled={busy} onClick={() => setPanel("plans")}><CreditCard size={15} />修改套餐</Button>}
      <Button onClick={() => setPanel("devices")}>
        <MonitorSmartphone size={15} />
        已登录设备
      </Button>
      {panel === "plans" && refresh && <PlanDialog close={close} refresh={refresh} />}
      {panel === "devices" && <Devices close={close} />}
      {panel === "traffic" && <TrafficSettings network={network} close={close} />}
    </div>
  );
}
