import { LoginService } from "./login-service.mjs";

export async function runNetworkApi(command, { service = new LoginService() } = {}) {
  if (command === "status") return service.status();
  if (command === "login") return service.login();
  throw new Error(`未知网络 API 命令: ${command}`);
}
