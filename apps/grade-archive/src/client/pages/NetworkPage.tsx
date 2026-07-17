import { AlertTriangle, CheckCircle2, RefreshCw, Wifi, WifiOff } from "lucide-react";

import { getNetworkStatus, type NetworkStatus } from "../api";
import { useApiQuery } from "../hooks/useApiQuery";
import "../network.css";

const environmentLabel: Readonly<Record<NetworkStatus["environment"], string>> = {
  campus: "校园网",
  dorm: "宿舍网",
  unknown: "未识别",
};
const stateLabel: Readonly<Record<NetworkStatus["state"], string>> = {
  online: "已联网",
  captive: "等待认证",
  unknown: "未识别认证门户",
};

function NetworkIcon({ state }: { state: NetworkStatus["state"] }) {
  if (state === "online") return <CheckCircle2 size={30} aria-hidden="true" />;
  return state === "captive" ? <Wifi size={30} aria-hidden="true" /> : <WifiOff size={30} aria-hidden="true" />;
}

export function NetworkPage() {
  const { state, reload } = useApiQuery(getNetworkStatus);

  if (state.status === "loading") return <div className="loading">正在检查网络状态...</div>;
  if (state.status === "error") return <div className="error-state" role="alert"><AlertTriangle /><div><strong>无法检查网络</strong><p>{state.error.message}</p><button type="button" onClick={reload}><RefreshCw size={15} />重试</button></div></div>;

  const network = state.data;
  const environment = environmentLabel[network.environment];
  const networkName = network.ssid ?? environment;
  return <section className="panel network-panel">
    <header className="panel-heading"><div><h3>网络连接</h3><span>北工大校园与宿舍网络</span></div><button className="icon-button" type="button" onClick={reload} aria-label="刷新网络状态" title="刷新网络状态"><RefreshCw size={16} /></button></header>
    <div className={`network-overview ${network.state}`}><NetworkIcon state={network.state} /><div><strong>{stateLabel[network.state]}</strong><span>{networkName}</span></div></div>
    <dl className="network-details"><div><dt>当前 Wi-Fi</dt><dd>{network.ssid ?? "未连接"}</dd></div><div><dt>网络环境</dt><dd>{environment}</dd></div></dl>
  </section>;
}
