import { isIP } from 'node:net';
import { buildUrl, fetchText, networkErrorCode, parseJsonp } from './protocol.mjs';
import { physicalDormFetch } from './physical-dorm.mjs';
import { DORM_PORTAL_URL } from './portals.mjs';

function token(random) {
  const value = Number(random());
  return String(Number.isInteger(value) && value >= 1 ? value : Math.floor(value * 100000));
}

function match(html, expression, fallback = '') {
  return String(html).match(expression)?.[1]?.trim() ?? fallback;
}

function query(url, ...names) {
  for (const name of names) {
    const value = url.searchParams.get(name)?.trim();
    if (value) return value;
  }
  return '';
}

function ipv4(value) {
  if (isIP(String(value)) !== 4) throw new Error('宿舍门户未提供有效的客户端 IPv4 地址');
  return value;
}

export function ipv4ToUint32(value) {
  return ipv4(value).split('.').reduce((result, part) => result * 256 + Number(part), 0);
}

function mac(value = '000000000000') {
  const normalized = String(value).replace(/[:-]/g, '').toLowerCase();
  if (!/^[0-9a-f]{12}$/.test(normalized)) throw new Error('宿舍门户提供的 MAC 地址无效');
  return normalized;
}

function port(value) {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) throw new Error('宿舍门户提供的认证端口无效');
  return String(Number(value));
}

function apiBase(origin, value) {
  const url = new URL(origin);
  url.port = port(value);
  return url.origin;
}

function configNumber(value, fallback, name, allowed) {
  const parsed = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || (allowed && !allowed.includes(parsed))) throw new Error(`宿舍门户配置中的 ${name} 无效`);
  return parsed;
}

function loginOutcome(response) {
  if ([1, '1', 'ok'].includes(response?.result)) return { success: true, message: '认证请求已受理。' };
  const portalCode = Number(response?.ret_code);
  // Another request may have completed authentication after our initial check.
  // LoginService still verifies the current portal session before accepting this.
  if (portalCode === 2) return { success: true, code: 'already_online', message: '门户提示当前终端已在线，正在复核。' };
  if (portalCode === 3) return { success: false, code: 'portal_busy', message: '宿舍认证服务繁忙，请稍后重试。' };
  if ([6, 8, 10].includes(portalCode)) return { success: false, code: 'portal_timeout', message: '宿舍认证服务响应超时，请稍后重试。' };

  const message = typeof response?.msg === 'string' ? response.msg : '';
  if (/超时|\b(?:timeout|timed\s+out)\b/i.test(message)) return { success: false, code: 'portal_timeout', message: '宿舍认证服务响应超时，请稍后重试。' };
  if (/繁忙|系统忙|\bbusy\b/i.test(message)) return { success: false, code: 'portal_busy', message: '宿舍认证服务繁忙，请稍后重试。' };
  const policyFailure = /锁定|冻结|过期|首次|修改密码|策略|权限|绑定|超时|繁忙|\b(?:policy|expired|locked|bind|timeout|busy)\b/i.test(message);
  const rejected = !policyFailure && (
    /(?:账号|帐号|账户|用户名|用户)(?:(?:或|和|\/)密码)?(?:错误|不正确|不存在)|(?:密码|口令)(?:错误|不正确|不匹配|校验失败)/.test(message)
    || /\b(?:invalid|incorrect|wrong)\s+(?:(?:user(?:name)?|account)\s*(?:or|and|\/)\s*)?(?:password|credentials|username)\b|\b(?:user(?:name)?|account)\s+(?:not\s+found|does\s+not\s+exist)\b|\bpassword\s+(?:incorrect|invalid|mismatch)\b/i.test(message)
  );
  return rejected
    ? { success: false, code: 'credential_rejected', credentialRejected: true, message: '账号或密码错误。' }
    : { success: false, code: 'login_failed', credentialRejected: false, message: '宿舍门户未完成认证，请稍后重试。' };
}

export function parseLanding(html, portalUrl = DORM_PORTAL_URL) {
  const landing = new URL(portalUrl);
  // Match a41.js: explicit redirect context takes priority over HTML variables.
  const clientIp = ipv4(query(landing, 'ip', 'wlanuserip', 'userip', 'user-ip', 'client_ip', 'UserIP', 'uip', 'station_ip')
    || match(html, /v46ip\s*=\s*['"]\s*([0-9.]+)\s*['"]/i)
    || match(html, /ss5\s*=\s*['"]\s*([0-9.]+)\s*['"]/i));
  const clientMac = query(landing, 'mac', 'usermac', 'user-mac', 'wlanusermac', 'umac', 'client_mac', 'station_mac')
    || match(html, /ss4\s*=\s*['"]([0-9a-f:-]+)['"]/i, '000000000000');
  const authPort = match(html, /authloginport\s*=\s*['"]?([0-9]+)/i, '801');
  return {
    // Context is persisted for logout. Keep parsed network fields, never an
    // arbitrary query string that could contain a credential or redirect token.
    landingUrl: new URL(landing.pathname, landing.origin).toString(),
    origin: landing.origin,
    hostname: landing.hostname,
    eportalBase: apiBase(landing.origin, authPort),
    clientIp,
    clientIpv6: query(landing, 'UserV6IP'),
    vlan: query(landing, 'vlan', 'vlanid') || match(html, /vlanid\s*=\s*['"]?([0-9]+)/i, '0'),
    mac: mac(clientMac),
    acIp: query(landing, 'wlanacip', 'acip', 'switchip', 'nasip', 'nas-ip'),
    acName: query(landing, 'wlanacname', 'sysname', 'nasname', 'nas-name'),
    apMac: mac(query(landing, 'apmac', 'ap_mac') || undefined),
    gatewayId: mac(query(landing, 'gw_id', 'gw_mac') || undefined),
    ssid: query(landing, 'ssid', 'essid'),
    areaId: query(landing, 'areaID'),
  };
}

async function requestJsonp(base, path, params, { fetchImpl, random }) {
  const callback = `bjut${token(random)}`;
  const url = buildUrl(base, path, { callback, ...params, v: token(random), lang: 'zh' });
  const { response, body } = await fetchText(url, { fetchImpl });
  if (!response.ok) throw new Error(`宿舍门户请求失败：HTTP ${response.status}`);
  return parseJsonp(body);
}

export async function bootstrap({ portalUrl = DORM_PORTAL_URL, fetchImpl = physicalDormFetch, random = Math.random } = {}) {
  const { response, body: landingHtml } = await fetchText(portalUrl, { fetchImpl });
  if (!response.ok) throw new Error(`宿舍入口请求失败：HTTP ${response.status}`);
  const context = parseLanding(landingHtml, portalUrl);
  const [config, jsVersion] = await Promise.all([
    requestJsonp(context.eportalBase, '/eportal/portal/page/loadConfig', {
      program_index: '',
      wlan_vlan_id: context.vlan,
      wlan_user_ip: Buffer.from(context.clientIp).toString('base64'),
      wlan_user_ipv6: Buffer.from(context.clientIpv6).toString('base64'),
      wlan_user_ssid: context.ssid,
      wlan_user_areaid: context.areaId,
      wlan_ac_ip: Buffer.from(context.acIp).toString('base64'),
      wlan_ap_mac: context.apMac,
      gw_id: context.gatewayId,
      jsVersion: '4.X',
    }, { fetchImpl, random }),
    (async () => {
      try {
        const { body } = await fetchText(new URL('/a40.js', context.origin).toString(), { fetchImpl });
        return match(body, /jsVersion\s*=\s*['"]([^'"]+)['"]/i, '4.2.1');
      } catch (error) {
        if (['EACCES', 'EPERM'].includes(networkErrorCode(error))) throw error;
        // The inspected portal's optional bundle uses this protocol version.
        return '4.2.1';
      }
    })(),
  ]);
  if (![1, '1'].includes(config?.code) || !config.data || typeof config.data !== 'object' || Array.isArray(config.data)) throw new Error('宿舍门户配置加载失败');
  if (config.data.account_suffix !== undefined && typeof config.data.account_suffix !== 'string') throw new Error('宿舍门户账号后缀配置无效');
  return {
    ...context,
    eportalBase: apiBase(context.origin, config.data.ep_http_port || new URL(context.eportalBase).port || '801'),
    suffix: config.data.account_suffix || '',
    loginMethod: String(configNumber(config.data.login_method, 0, 'login_method')),
    accountPrefix: configNumber(config.data.account_prefix, 0, 'account_prefix', [0, 1]),
    customPerceive: configNumber(config.data.custom_perceive, 0, 'custom_perceive', [0, 1]),
    checkOnlineMethod: configNumber(config.data.check_online_method, 0, 'check_online_method', [0, 1]),
    jsVersion,
  };
}

export async function login({ portalUrl = DORM_PORTAL_URL, credentials, fetchImpl = physicalDormFetch, random = Math.random } = {}) {
  const context = await bootstrap({ portalUrl, fetchImpl, random });
  if (context.loginMethod !== '1') return {
    success: false, environment: 'dorm', code: 'unsupported_login_method',
    message: '当前宿舍门户认证方式尚不支持。', context,
  };
  const username = credentials.username;
  const existingSuffix = username.includes('@') ? username.slice(username.indexOf('@')) : '';
  if (existingSuffix && existingSuffix !== context.suffix) return {
    success: false, environment: 'dorm', code: 'account_suffix_mismatch', credentialRejected: true,
    message: '账号后缀与当前宿舍门户不一致，请使用学号或匹配的完整账号。', context,
  };
  const account = existingSuffix ? username : `${username}${context.suffix}`;
  const prefix = context.accountPrefix === 1 ? (context.customPerceive === 1 ? ',b,' : ',0,') : '';
  const response = await requestJsonp(context.eportalBase, '/eportal/portal/login', {
    login_method: context.loginMethod,
    user_account: `${prefix}${account}`,
    user_password: credentials.password,
    wlan_user_ip: context.clientIp,
    wlan_user_ipv6: context.clientIpv6,
    wlan_user_mac: context.mac,
    wlan_ac_ip: context.acIp,
    wlan_ac_name: context.acName,
    jsVersion: context.jsVersion,
    terminal_type: 1,
  }, { fetchImpl, random });
  return {
    ...loginOutcome(response),
    environment: 'dorm',
    context,
  };
}

export async function status({ portalUrl = DORM_PORTAL_URL, context, fetchImpl = physicalDormFetch, random = Math.random } = {}) {
  context ??= await bootstrap({ portalUrl, fetchImpl, random });
  // Older saved contexts used online_list unconditionally and have no method.
  const method = context.checkOnlineMethod ?? 1;
  let response;
  if (method === 1 || method === '1') {
    const numericIp = ipv4ToUint32(context.clientIp);
    response = await requestJsonp(context.eportalBase, '/eportal/portal/online_list', {
      user_account: '',
      user_password: '',
      wlan_user_mac: mac(context.mac).toUpperCase(),
      wlan_user_ip: numericIp,
      curr_user_ip: numericIp,
      jsVersion: context.jsVersion,
    }, { fetchImpl, random });
  } else if (method === 0 || method === '0') {
    response = await requestJsonp(context.origin ?? new URL(context.landingUrl ?? portalUrl).origin, '/drcom/chkstatus', {
      jsVersion: context.jsVersion,
    }, { fetchImpl, random });
  } else {
    throw new Error('宿舍门户在线查询方式不受支持');
  }
  if (![0, '0', 1, '1', 'ok'].includes(response?.result)) throw new Error('宿舍门户在线状态响应无效');
  return { online: [1, '1', 'ok'].includes(response.result), environment: 'dorm', context };
}

export async function logout({ context, fetchImpl = physicalDormFetch, random = Math.random } = {}) {
  const response = await requestJsonp(context.eportalBase, '/eportal/portal/logout', {
    login_method: context.loginMethod,
    user_account: '',
    user_password: '',
    wlan_user_ip: context.clientIp,
    wlan_user_mac: context.mac,
    jsVersion: context.jsVersion,
  }, { fetchImpl, random });
  return { success: [1, '1', 'ok'].includes(response?.result), environment: 'dorm', message: response?.msg ?? '' };
}
