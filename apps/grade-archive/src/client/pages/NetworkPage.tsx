import { IconTile } from "../components/ui/IconTile";
import { CheckCircle2, LogIn, RefreshCw, Wifi, WifiOff } from "lucide-react";
import { useState } from "react";

import { loginNetwork, requestWifiNameAccess, type NetworkStatus } from "../api";
import { useToast } from "../components/ToastProvider";
import { NetworkBilling } from "../components/NetworkBilling";
import { useNetworkStatus } from "../hooks/useNetworkStatus";
import { networkLabel, safePortal, wifiLabel } from '../network-presentation';
import "../network.css";

export function NetworkPage() {
  return <div className="network-page">
    <NetworkBilling />
    <ConnectionPanel />
  </div>;
}

function ConnectionPanel() {
  const { state, reload } = useNetworkStatus();
  const { notify } = useToast();
  const [loggingIn, setLoggingIn] = useState(false);

  async function authorizeName() {
    try {
      await requestWifiNameAccess();
      notify({kind:'success',message:'已打开名称读取设置，完成授权后返回此页即可。'});
    } catch (error) {
      notify({kind:'error',message:error instanceof Error ? error.message : String(error)});
    }
  }

  async function login() {
    setLoggingIn(true);
    try {
      const result = await loginNetwork();
      notify({ kind: result.success ? "success" : "error", message: result.message });
    } catch (error) {
      notify({ kind: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoggingIn(false);
      reload();
    }
  }

  const network: NetworkStatus = state.status === "success" ? state.data : { configured: false, state: "unknown", environment: "unknown", ssid: null, checking: true };
  const portal = safePortal(network);
  const portalVerification = network.environment === 'dorm'
    ? network.state === 'online' ? '已核验宿舍认证会话' : '已识别宿舍认证入口'
    : '已核验校园认证会话';
  const verification = network.verification === 'portal' ? portalVerification
    : network.verification === 'internet' ? '已通过互联网连通性检查' : '等待完成网络检查';
  const source = network.authenticating ? '正在使用已保存的账号认证'
    : network.cached ? (network.error ? '检查失败，显示上次结果' : '上次检查结果')
    : network.error ? '本次检查失败，请重试'
    : network.monitorError ? '网络监控暂不可用'
    : network.lastLoginError ? '可重新尝试联网' : verification;
  const Icon = network.state === 'online' ? CheckCircle2 : network.state === 'captive' ? Wifi : WifiOff;
  const wifiConnection = network.wifiConnected === true || network.ssid ? '已连接' : network.wifiConnected === false ? '未连接' : '尚未确认';
  return <section className="panel network-panel">
    <header className="panel-heading"><div><h3>Wi-Fi 与校园认证</h3></div><button className="icon-button" type="button" onClick={reload} aria-label="刷新网络状态" data-tip="刷新网络状态"><RefreshCw size={16} /></button></header>
    <div className={`network-overview ${network.error ? 'unknown' : network.state}`}><IconTile icon={Icon} /><div><strong>{state.status === "error" ? "无法检查网络" : networkLabel(network)}</strong><span>{state.status === "error" ? state.error.message : source}{network.checking && network.state !== 'unknown' ? ' · 正在更新' : ''}</span></div></div>
    <dl className="network-details">
      <div><dt>Wi-Fi 名称</dt><dd>{wifiLabel(network)}</dd></div>
      <div><dt>Wi-Fi 连接</dt><dd>{wifiConnection}</dd></div>
      <div><dt>认证入口</dt><dd>{portal ? <a href={portal} target="_blank" rel="noreferrer">{new URL(portal).host}</a> : network.checking ? '正在识别…' : '未检测到校园认证入口'}</dd></div>
      <div><dt>认证状态</dt><dd>{network.authenticating ? '正在认证…' : network.verification === 'portal' && network.state === 'online' ? '已认证' : network.state === 'captive' ? '需要登录' : '尚未核验'}</dd></div>
    </dl>
    <div className="network-actions"><button className="primary-button" type="button" disabled={loggingIn || network.authenticating} onClick={() => void login()}><LogIn size={15} />{loggingIn || network.authenticating ? "正在联网" : "立即联网"}</button></div>
    {network.ssidStatus === 'restricted' ? <div className="network-note"><p>显示 Wi-Fi 名称需要定位权限。</p><button type="button" className="secondary-button" onClick={() => void authorizeName()}>设置名称读取权限</button></div> : null}
  </section>;
}
