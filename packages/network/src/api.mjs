import { openWifiAuthorization } from "./wifi-helper.mjs";
import { LoginService } from "./login-service.mjs";
import { restoreClashRecovery } from "./clash-recovery.mjs";

export async function runNetworkApi(command, { service = new LoginService() } = {}) {
  if (command === "wifi-authorization") return openWifiAuthorization();
  if (command === "restore-recovery") return restoreClashRecovery();
  if (command === "status") return service.status();
  if (command === "login-auto") return service.login({ automatic: true });
  if (command === "login") return service.login({ prepare: true });
  throw new Error(`未知网络 API 命令: ${command}`);
}
