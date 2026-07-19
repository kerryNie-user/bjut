import * as campus from "./campus.mjs";
import * as agent from "./agent.mjs";
import { HELP, parseArgs } from "./cli.mjs";
import { CredentialStore, promptCredentials } from "./credentials.mjs";
import { probeNetwork } from "./discovery.mjs";
import * as dorm from "./dorm.mjs";
import { retryLogin } from "./retry.mjs";
import { StateStore } from "./state.mjs";
import { startWebServer } from "./web-server.mjs";
import { connectWifi, findPreferredWifi, readWifiSsid, resolveNetwork } from "./wifi.mjs";

function environmentName(environment) {
  return environment === "dorm" ? "宿舍网" : environment === "campus" ? "校园网" : "未知网络";
}

export async function main(
  argv,
  {
    io = console,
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
    io.log("凭据已安全保存到 macOS 钥匙串。");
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
    io.log("后台自动登录已卸载，钥匙串凭据已保留。");
    return 0;
  }

  if (args.command === "status" || args.command === "test") {
    const network = resolveNetwork(await probeNetworkImpl(), await readWifiSsidImpl());
    if (network.state === "online") io.log("状态：已经联网。");
    else if (network.state === "captive") io.log(`状态：等待认证，环境：${environmentName(network.environment)}。`);
    else io.log("状态：未发现可识别的北工大认证门户。");
    if (args.command === "test") {
      io.log(`钥匙串凭据：${(await credentialStore.get()) ? "已配置" : "未配置"}。`);
    }
    return network.state === "unknown" ? 1 : 0;
  }

  if (args.command === "login") {
    let ssid = await readWifiSsidImpl();
    let network = resolveNetwork(await probeNetworkImpl(), ssid);
    if (network.state === "online") {
      io.log("已经联网，无需重复认证。");
      return 0;
    }
    const candidate = await findPreferredWifiImpl();
    if (candidate && candidate.ssid !== ssid) {
      await connectWifiImpl(candidate);
      ssid = await readWifiSsidImpl();
      network = resolveNetwork(await probeNetworkImpl(), ssid);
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
    let result;
    try {
      result = await retryLoginImpl(() =>
        adapter.login({ portalUrl: network.portalUrl, credentials }),
      );
    } catch {
      io.error(`${environmentName(network.environment)}认证请求失败。`);
      return 1;
    }
    if (!result?.success) {
      io.error(result?.credentialRejected ? "认证失败：账号或密码错误。" : "认证失败，请稍后重试。");
      return 1;
    }
    const state = network.environment === "dorm"
      ? { environment: "dorm", context: result.context }
      : { environment: "campus", portalUrl: network.portalUrl };
    await stateStore.save(state);
    io.log(`${environmentName(network.environment)}认证成功。`);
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
