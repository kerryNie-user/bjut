import * as campus from "./campus.mjs";
import * as agent from "./agent.mjs";
import { HELP, parseArgs } from "./cli.mjs";
import { CredentialStore, promptCredentials } from "./credentials.mjs";
import { probeNetwork } from "./discovery.mjs";
import * as dorm from "./dorm.mjs";
import { LoginService } from "./login-service.mjs";
import { createLogger, errorSummary, redactSecrets, sanitizeLogUrl } from "./log.mjs";
import { networkErrorCode } from "./protocol.mjs";
import { retryLogin } from "./retry.mjs";
import { StateStore } from "./state.mjs";
import { startWebServer } from "./web-server.mjs";
import { connectWifi, findPreferredWifi, readWifiSsid } from "./wifi.mjs";

function environmentName(environment) {
  return environment === "dorm" ? "宿舍网" : environment === "campus" ? "校园网" : "未知网络";
}

function logProbe(io, phase, network, ssid) {
  io.log("网络探测完成", {
    phase,
    ssid,
    state: network.state,
    environment: network.environment ?? "unknown",
    portalUrl: network.portalUrl ? sanitizeLogUrl(network.portalUrl) : undefined,
    failures: network.failures,
    ...(network.detection ? { detection: network.detection } : {}),
  });
}

export async function main(
  argv,
  {
    io = createLogger(),
    probeNetworkImpl = probeNetwork,
    credentialStore = new CredentialStore(),
    promptCredentialsImpl = promptCredentials,
    campusAdapter = campus,
    dormAdapter = dorm,
    stateStore = new StateStore(),
    retryLoginImpl = retryLogin,
    agentManager = agent,
    webServerStarter = startWebServer,
    readWifiSsidImpl = readWifiSsid,
    findPreferredWifiImpl = findPreferredWifi,
    connectWifiImpl = connectWifi,
  } = {},
) {
  const args = parseArgs(argv);
  if (args.command === "help") {
    io.log(HELP);
    return 0;
  }

  if (args.command === "setup") {
    const credentials = await promptCredentialsImpl();
    await credentialStore.set(credentials);
    io.log("凭据已安全保存到系统凭据存储。");
    return 0;
  }

  if (args.command === "web") {
    const app = await webServerStarter();
    io.log(`本地登录页面已启动：${app.url}`);
    io.log("关闭此终端窗口即可停止本地后端。");
    return 0;
  }

  if (args.command === "install-agent") {
    await agentManager.installAgent();
    io.log("后台自动登录已安装，每 60 秒检查一次网络状态。");
    return 0;
  }

  if (args.command === "uninstall-agent") {
    await agentManager.uninstallAgent();
    io.log("后台自动登录已卸载，系统凭据已保留。");
    return 0;
  }

  // Use the same portal selection and session verification as the local API.
  // A public Internet response cannot prove that a dorm session is authenticated.
  const loginService = new LoginService({
    probeNetworkImpl, credentialStore, campusAdapter, dormAdapter, stateStore,
    retryLoginImpl, readWifiSsidImpl, findPreferredWifiImpl, connectWifiImpl,
  });
  const inspectNetwork = async (ssid, phase) => {
    const network = await loginService.loginNetwork(ssid);
    logProbe(io, phase, network, ssid);
    if (network.detection === "physical_portal") {
      io.log(`${environmentName(network.environment)}会话验证完成`, { ssid, online: network.state === "online" });
    }
    return network;
  };
  const reportCheckFailure = error => {
    io.error("网络会话验证失败", { code: networkErrorCode(error) ?? "PORTAL_CHECK_FAILED" });
  };

  if (args.command === "status" || args.command === "test") {
    const ssid = await readWifiSsidImpl();
    let network;
    try { network = await inspectNetwork(ssid, "status"); }
    catch (error) { reportCheckFailure(error); return 1; }
    if (network.state === "online") io.log("状态：已经联网。");
    else if (network.state === "captive") io.log(`状态：等待认证，环境：${environmentName(network.environment)}。`);
    else io.log("状态：未发现可识别的北工大认证门户。");
    if (args.command === "test") {
      io.log(`系统凭据：${(await credentialStore.get()) ? "已配置" : "未配置"}。`);
    }
    return network.state === "unknown" ? 1 : 0;
  }

  if (args.command === "login") {
    io.log("自动检查开始", { command: "login", nonInteractive: args.nonInteractive });
    let ssid = await readWifiSsidImpl();
    let network;
    try {
      network = await inspectNetwork(ssid, "initial");
    } catch (error) {
      reportCheckFailure(error);
      return 1;
    }
    if (network.state === "online") {
      io.log("已经联网，无需重复认证。");
      return 0;
    }
    const candidate = network.environment === "unknown" ? await findPreferredWifiImpl() : null;
    if (network.environment === "unknown") io.log("Wi-Fi 候选扫描完成", candidate
      ? { ssid: candidate.ssid, environment: candidate.environment, signalDbm: candidate.signalDbm }
      : { candidate: "none" });
    if (candidate && candidate.ssid !== ssid) {
      io.log("开始切换 Wi-Fi", { from: ssid, to: candidate.ssid, signalDbm: candidate.signalDbm });
      await connectWifiImpl(candidate);
      ssid = await readWifiSsidImpl();
      try {
        network = await inspectNetwork(ssid, "after_wifi_connect");
      } catch (error) {
        reportCheckFailure(error);
        return 1;
      }
      if (network.state === "online") {
        io.log(`已连接 ${candidate.ssid}，无需重复认证。`);
        return 0;
      }
    }
    if (network.state !== "captive" || !["campus", "dorm"].includes(network.environment)) {
      io.error("未发现可识别的北工大认证门户。");
      return 1;
    }

    let credentials = await credentialStore.get();
    if (!credentials) {
      if (args.nonInteractive) {
        io.error("尚未配置凭据，请先运行 setup。");
        return 2;
      }
      credentials = await promptCredentialsImpl();
      await credentialStore.set(credentials);
    }

    const adapter = network.environment === "dorm" ? dormAdapter : campusAdapter;
    io.log("开始认证", {
      ssid,
      environment: network.environment,
      portalUrl: network.portalUrl ? sanitizeLogUrl(network.portalUrl) : undefined,
    });
    let result;
    const options = loginService.portalOptions(network);
    try {
      result = await retryLoginImpl(() =>
        adapter.login({ ...options, credentials }),
      );
    } catch (error) {
      io.error(`${environmentName(network.environment)}认证请求失败`, {
        reason: redactSecrets(errorSummary(error), [credentials.username, credentials.password]),
      });
      return 1;
    }
    if (!result?.success) {
      io.error(result?.credentialRejected ? "认证失败：账号或密码错误。" : "认证失败，请稍后重试。", {
        environment: network.environment,
        reason: redactSecrets(result?.message || "认证接口未返回原因", [credentials.username, credentials.password]),
      });
      return 1;
    }
    const verified = await loginService.completeLogin({ result, network, environment: network.environment, options });
    if (!verified.success) {
      io.error(verified.message, { environment: verified.environment, code: verified.code });
      return 1;
    }
    io.log(verified.message, {
      ssid,
      environment: network.environment,
      transport: result.transport,
    });
    return 0;
  }

  if (args.command === "logout") {
    const state = await stateStore.load();
    if (!state || !["campus", "dorm"].includes(state.environment)) {
      io.error("没有可用的上次登录上下文，无法安全注销。");
      return 1;
    }
    const result = state.environment === "dorm"
      ? await dormAdapter.logout({ context: state.context })
      : await campusAdapter.logout({ portalUrl: state.portalUrl });
    io.log(result.success ? "注销成功。" : "注销失败。");
    return result.success ? 0 : 1;
  }

  throw new Error(`命令尚未实现: ${args.command}`);
}
