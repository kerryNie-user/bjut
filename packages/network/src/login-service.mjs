import * as campus from "./campus.mjs";
import { CredentialStore } from "./credentials.mjs";
import { probeNetwork } from "./discovery.mjs";
import * as dorm from "./dorm.mjs";
import { retryLogin } from "./retry.mjs";
import { StateStore } from "./state.mjs";
import { connectWifi, findPreferredWifi, readWifiSsid, resolveNetwork } from "./wifi.mjs";

export class LoginService {
  constructor({
    probeNetworkImpl = probeNetwork,
    credentialStore = new CredentialStore(),
    campusAdapter = campus,
    dormAdapter = dorm,
    retryLoginImpl = retryLogin,
    stateStore = new StateStore(),
    readWifiSsidImpl = readWifiSsid,
    findPreferredWifiImpl = findPreferredWifi,
    connectWifiImpl = connectWifi,
  } = {}) {
    this.probeNetwork = probeNetworkImpl;
    this.credentialStore = credentialStore;
    this.campusAdapter = campusAdapter;
    this.dormAdapter = dormAdapter;
    this.retryLogin = retryLoginImpl;
    this.stateStore = stateStore;
    this.readWifiSsid = readWifiSsidImpl;
    this.findPreferredWifi = findPreferredWifiImpl;
    this.connectWifi = connectWifiImpl;
  }

  async status() {
    const [probedNetwork, credentials, ssid] = await Promise.all([
      this.probeNetwork(),
      this.credentialStore.get(),
      this.readWifiSsid(),
    ]);
    const network = await this.verifyCampusSession(resolveNetwork(probedNetwork, ssid));
    return {
      configured: Boolean(credentials),
      state: network.state,
      environment: network.environment,
      ssid,
    };
  }

  async saveCredentials(credentials) {
    await this.credentialStore.set(credentials);
    return { configured: true };
  }

  async verifyCampusSession(network) {
    if (network.state !== "online" || network.environment !== "campus") return network;
    const result = await this.campusAdapter.status({ portalUrl: network.portalUrl });
    return result.online ? network : { ...network, state: "captive" };
  }

  async login() {
    let [probedNetwork, ssid] = await Promise.all([this.probeNetwork(), this.readWifiSsid()]);
    let network = resolveNetwork(probedNetwork, ssid);
    network = await this.verifyCampusSession(network);
    if (network.state === "online") {
      return {
        success: true,
        state: "online",
        environment: network.environment,
        message: "已经联网，无需重复认证。",
      };
    }

    const candidate = await this.findPreferredWifi();
    if (candidate && candidate.ssid !== ssid) {
      await this.connectWifi(candidate);
      ssid = await this.readWifiSsid();
      probedNetwork = await this.probeNetwork();
      network = resolveNetwork(probedNetwork, ssid);
      network = await this.verifyCampusSession(network);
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
    let result;
    try {
      result = await this.retryLogin(() => adapter.login({
        portalUrl: network.portalUrl,
        credentials,
      }));
    } catch {
      return {
        success: false,
        state: "captive",
        environment,
        code: "request_failed",
        message: "认证请求失败，请稍后重试。",
      };
    }
    if (!result?.success) {
      return {
        success: false,
        state: "captive",
        environment,
        code: result?.credentialRejected ? "credential_rejected" : "login_failed",
        message: result?.credentialRejected ? "账号或密码错误。" : "认证失败，请稍后重试。",
      };
    }

    const state = environment === "dorm"
      ? { environment: "dorm", context: result.context }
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
