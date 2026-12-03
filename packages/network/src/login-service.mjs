import { prepareCampus } from "./prepare-campus.mjs";
import * as campus from "./campus.mjs";
import { CredentialStore } from "./credentials.mjs";
import { probeNetwork } from "./discovery.mjs";
import * as dorm from "./dorm.mjs";
import { retryLogin } from "./retry.mjs";
import { StateStore } from "./state.mjs";
import { isTransportError, networkErrorCode } from "./protocol.mjs";
import { connectWifi, findPreferredWifi, readWifiSsid, readWifiInfo, resolveNetwork } from "./wifi.mjs";

const knownLoginMessages = {
  account_suffix_mismatch: '账号后缀与当前宿舍门户不一致，请使用学号或匹配的完整账号。',
  unsupported_login_method: '当前宿舍门户认证方式尚不支持。',
  portal_busy: '宿舍认证服务繁忙，请稍后重试。',
  portal_timeout: '宿舍认证服务响应超时，请稍后重试。',
};

function publicPortalUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function loginFailure(error, environment, stage = 'request') {
  const systemCode = networkErrorCode(error);
  const permissionDenied = systemCode === 'EACCES' || systemCode === 'EPERM';
  if (systemCode === 'CLASH_RESTORE_FAILED') return {
    success: false, state: 'unknown', environment, code: 'clash_restore_failed',
    message: 'Clash 原状态恢复失败，请检查 Clash 当前的模式和 TUN 状态。',
  };
  if (permissionDenied) return {
    success: false, state: 'captive', environment,
    code: stage === 'prepare' ? 'clash_permission_denied' : 'permission_denied',
    message: stage === 'prepare'
      ? `无法访问 Clash 控制接口（${systemCode}），请检查本地服务权限。`
      : `系统拒绝了网络操作（${systemCode}），请检查运行程序的网络权限。`,
  };
  return {
    success: false, state: 'captive', environment,
    code: stage === 'prepare' ? 'clash_prepare_failed' : 'request_failed',
    message: stage === 'prepare' ? '暂时无法通过 Clash 控制接口准备校园认证。' : '认证请求失败，请稍后重试。',
  };
}

export class LoginService {
  constructor({
    probeNetworkImpl = probeNetwork,
    credentialStore = new CredentialStore(),
    campusAdapter = campus,
    dormAdapter = dorm,
    retryLoginImpl = retryLogin,
    stateStore = new StateStore(),
    readWifiSsidImpl,
    readWifiInfoImpl = readWifiInfo,
    findPreferredWifiImpl = findPreferredWifi,
    connectWifiImpl = connectWifi,
    prepareCampusImpl = prepareCampus,
  } = {}) {
    this.probeNetwork = probeNetworkImpl;
    this.credentialStore = credentialStore;
    this.campusAdapter = campusAdapter;
    this.dormAdapter = dormAdapter;
    this.retryLogin = retryLoginImpl;
    this.stateStore = stateStore;
    this.readWifiSsid = readWifiSsidImpl ?? readWifiSsid;
    this.readWifiInfo = readWifiSsidImpl ? async () => ({ ssid: await readWifiSsidImpl() }) : readWifiInfoImpl;
    this.findPreferredWifi = findPreferredWifiImpl;
    this.connectWifi = connectWifiImpl;
    this.prepareCampus = prepareCampusImpl;
  }

  async status(onUpdate = () => {}) {
    let network = { state: 'unknown', environment: 'unknown' };
    let wifi = null;
    let configured = false;
    const snapshot = () => ({
      configured,
      state: network.state,
      environment: network.environment,
      ssid: wifi?.ssid ?? null,
      ...(wifi?.ssidStatus ? { ssidStatus: wifi.ssidStatus, wifiConnected: wifi.connected } : {}),
      portalUrl: publicPortalUrl(network.portalUrl),
      verification: network.detection === 'physical_portal' ? 'portal' : network.state === 'online' && network.environment === 'unknown' ? 'internet' : 'unknown',
    });
    await Promise.all([
      (this.credentialStore.username ? this.credentialStore.username() : this.credentialStore.get()).then(value => { configured = Boolean(value); onUpdate(snapshot()); }),
      (async () => {
        wifi = await this.readWifiInfo();
        network = { ...resolveNetwork({}, wifi.ssid), state: 'unknown' };
        onUpdate(snapshot());
        if (network.environment !== 'unknown') {
          try {
            network = await this.verifyPortalSession(network);
          } catch (error) {
            // Only a completed transport failure can invite automatic fallback.
            // A provisional SSID snapshot must never trigger authentication.
            if (!isTransportError(error)) throw error;
            network = { ...network, state: 'captive' };
          }
        } else {
          network = await this.verifyDiscoveredSession(resolveNetwork(await this.probeNetwork(), wifi.ssid));
        }
        onUpdate(snapshot());
      })(),
    ]);
    return snapshot();
  }

  async saveCredentials(credentials) {
    await this.credentialStore.set(credentials);
    return { configured: true };
  }

  async verifyPortalSession(network) {
    const adapter = network.environment === 'dorm' ? this.dormAdapter : this.campusAdapter;
    const result = await adapter.status(this.portalOptions(network));
    if (typeof result?.online !== 'boolean') throw new Error('门户在线状态响应无效');
    return { ...network, state: result.online ? 'online' : 'captive', detection: 'physical_portal' };
  }

  async verifyDiscoveredSession(network) {
    // A dorm redirect or working proxy never proves a RADIUS session exists.
    if (network.environment === 'dorm') return this.verifyPortalSession(network);
    if (network.detection === "physical_portal") return network;
    if (network.state !== "online" || network.environment !== "campus") return network;
    return this.verifyPortalSession(network);
  }

  async login({ prepare = false, automatic = false } = {}) {
    let network = { environment: 'unknown' };
    try {
      const ssid = await this.readWifiSsid();
      network = resolveNetwork({}, ssid);
      network = await this.loginNetwork(ssid);
      return await this.loginPrepared({ prepare, automatic, network, ssid });
    } catch (error) {
      return loginFailure(error, network.environment);
    }
  }

  async loginNetwork(ssid) {
    // Known BJUT associations must not wait for external connectivity probes.
    let network = resolveNetwork({}, ssid);
    if (network.environment !== 'unknown') {
      try {
        network = await this.verifyPortalSession(network);
      } catch (error) {
        // A transport failure may be transient after association. Try the direct
        // login once; permission and protocol errors must keep their diagnosis.
        if (!isTransportError(error)) throw error;
      }
    } else {
      network = await this.verifyDiscoveredSession(resolveNetwork(await this.probeNetwork(), ssid));
    }
    return network;
  }

  campusOptions(network) {
    return {
      portalUrl: network.portalUrl,
      // Never leak authentication into a proxy / fake-IP fallback.
      directOnly: !network.portalUrl || new URL(network.portalUrl).hostname === 'wlgn.bjut.edu.cn',
    };
  }

  portalOptions(network) {
    return network.environment === 'campus' ? this.campusOptions(network) : { portalUrl: network.portalUrl };
  }

  async loginPrepared({ prepare, automatic, network, ssid }) {
    const candidate = !automatic && network.environment === "unknown" && (prepare || network.state !== "online")
      ? await this.findPreferredWifi() : null;
    if (network.state === "online" && !candidate) {
      return {
        success: true,
        state: "online",
        environment: network.environment,
        message: "已经联网，无需重复认证。",
      };
    }

    if (candidate && candidate.ssid !== ssid) {
      await this.connectWifi(candidate);
      ssid = await this.readWifiSsid();
      network = await this.loginNetwork(ssid);
      if (network.state === "online") {
        return {
          success: true,
          state: "online",
          environment: network.environment,
          message: `已连接 ${candidate.ssid}。`,
        };
      }
    }

    const environment = network.environment;
    if (network.state !== "captive" || environment === "unknown") {
      return {
        success: false,
        state: network.state ?? "unknown",
        environment,
        code: "portal_not_found",
        message: "未发现可识别的北工大认证门户。",
      };
    }

    const credentials = await this.credentialStore.get();
    if (!credentials) {
      return {
        success: false,
        state: "captive",
        environment,
        code: "setup_required",
        message: "请先保存账号和密码。",
      };
    }

    const adapter = environment === "dorm" ? this.dormAdapter : this.campusAdapter;
    const options = this.portalOptions(network);
    let result;
    let prepared;
    let stage = 'request';
    let outcome;
    try {
      try {
        // Fast path: one direct request with the already saved credentials.
        result = await adapter.login({ ...options, credentials });
      } catch (error) {
        if ((!prepare && !automatic) || !isTransportError(error)) throw error;
        stage = 'prepare';
        prepared = await this.prepareCampus();
        stage = 'request';
        result = await this.retryLogin(() => adapter.login({ ...options, credentials }));
      }
      outcome = await this.completeLogin({ result, network, environment, options });
    } catch (error) {
      outcome = loginFailure(error, environment, stage);
    } finally {
      try { await prepared?.restore?.(); }
      catch { outcome = loginFailure({ code: 'CLASH_RESTORE_FAILED' }, environment); }
    }
    return outcome;
  }

  async completeLogin({ result, network, environment, options }) {
    if (!result?.success) {
      const knownMessage = knownLoginMessages[result?.code];
      return {
        success: false,
        state: "captive",
        environment,
        code: knownMessage ? result.code : result?.credentialRejected ? "credential_rejected" : "login_failed",
        message: knownMessage ?? (result?.credentialRejected ? "账号或密码错误。" : "认证失败，请稍后重试。"),
      };
    }

    let verified = false;
    let context = result.context;
    try {
      const status = environment === "campus"
        ? await this.campusAdapter.status(options)
        : await this.dormAdapter.status({ ...options, context });
      verified = status?.online === true;
      context = status?.context ?? context;
    } catch (error) {
      if (['EACCES', 'EPERM'].includes(networkErrorCode(error))) return loginFailure(error, environment);
      // A failed verification must never be reported as a successful login.
    }
    if (!verified) return { success: false, state: "captive", environment, code: "verification_failed", message: "认证请求已提交，但联网复核未通过。" };

    const state = environment === "dorm"
      ? { environment: "dorm", context }
      : { environment: "campus", portalUrl: network.portalUrl };
    await this.stateStore.save(state);
    return {
      success: true,
      state: "online",
      environment,
      message: `${environment === "dorm" ? "宿舍网" : "校园网"}认证成功。`,
    };
  }
}
