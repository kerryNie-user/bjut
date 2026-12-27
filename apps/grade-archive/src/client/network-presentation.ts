import type { NetworkStatus } from './api';

export function networkLabel(network: NetworkStatus): string {
  if (network.cached) return network.state === 'online' ? '上次已联网' : network.state === 'captive' ? '上次未认证' : '上次状态未知';
  if (network.authenticating) return '正在认证';
  if (network.lastLoginError) return '认证未完成';
  if (network.error) return '检查失败';
  if (network.state === 'online') return network.verification === 'portal' ? `${network.environment === 'dorm' ? '宿舍' : '校园'}认证已通过` : '已联网';
  if (network.state === 'captive') return '等待认证';
  return network.checking ? '检查中' : '尚未确认联网';
}

export function wifiLabel(network: NetworkStatus): string {
  if (network.ssid && network.ssid !== '<redacted>') return network.ssid;
  if (network.ssidStatus === 'restricted') return '系统隐藏了 Wi-Fi 名称';
  if (network.ssidStatus === 'disconnected') return '未连接 Wi-Fi';
  if (network.checking && !network.ssidStatus) return '正在读取…';
  return '暂时无法获取名称';
}

export function safePortal(network: NetworkStatus): string | null {
  if (!network.portalUrl) return null;
  try {
    const url = new URL(network.portalUrl);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
