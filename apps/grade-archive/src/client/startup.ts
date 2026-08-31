import {
  ApiError,
  getNetworkStatus,
  loginNetwork,
  startSync,
  type NetworkLoginResult,
  type NetworkStatus,
} from "./api";

export const APP_REFRESH_EVENT = "bjut:refresh";

interface StartupDependencies {
  readonly getNetworkStatus: () => Promise<NetworkStatus>;
  readonly loginNetwork: () => Promise<NetworkLoginResult>;
  readonly startSync: () => Promise<{ readonly fetchedCount: number }>;
}

const defaults: StartupDependencies = { getNetworkStatus, loginNetwork, startSync };

export async function runStartupCheck(dependencies: StartupDependencies = defaults) {
  const status = await dependencies.getNetworkStatus();
  if (status.state !== "online") {
    const login = await dependencies.loginNetwork();
    if (!login.success) throw new ApiError(login.code ?? "NETWORK_LOGIN_FAILED", login.message);
  }
  return dependencies.startSync();
}
