import { PlatformUnsupportedError } from "../../../src/domain/errors.js";
import { KeychainCredentialStore, type CredentialStore } from "../credentials/keychain.js";
import { WindowsCredentialStore } from "../credentials/windows.js";
import { LocalDomainService, type LocalDomainController } from "../local-domain/service.js";
import { WindowsLocalDomainService } from "../local-domain/windows-service.js";
import { CliNetworkService, type NetworkLoginResult, type NetworkMonitoringOptions, type NetworkService, type NetworkStatus } from "../network/network-service.js";

export interface PlatformServices {
  readonly credentials: CredentialStore;
  readonly localDomain: LocalDomainController;
  readonly network: NetworkService;
}

function unsupported(platform: NodeJS.Platform, capability: string): PlatformUnsupportedError {
  return new PlatformUnsupportedError(`${capability}尚未支持 ${platform}`);
}

class UnsupportedCredentialStore implements CredentialStore {
  constructor(private readonly platform: NodeJS.Platform) {}

  async has(): Promise<boolean> {
    return false;
  }

  async save(): Promise<void> {
    throw unsupported(this.platform, "安全凭据存储");
  }

  async read(): Promise<string> {
    throw unsupported(this.platform, "安全凭据存储");
  }

  async delete(): Promise<void> {
    throw unsupported(this.platform, "安全凭据存储");
  }
}

class UnsupportedNetworkService implements NetworkService {
  constructor(private readonly platform: NodeJS.Platform) {}

  async status(): Promise<NetworkStatus> {
    return { configured: false, state: "unknown", environment: "unknown", ssid: null };
  }

  async login(): Promise<NetworkLoginResult> {
    throw unsupported(this.platform, "校园网控制");
  }
}

class UnsupportedLocalDomainController implements LocalDomainController {
  constructor(private readonly platform: NodeJS.Platform) {}

  async applyAndRestart(): Promise<void> {
    throw unsupported(this.platform, "本地域名服务");
  }
}

export function createPlatformServices(platform: NodeJS.Platform = process.platform, networkOptions: Pick<NetworkMonitoringOptions, "getUsername"> = {}): PlatformServices {
  if (platform === "darwin") {
    return {
      credentials: new KeychainCredentialStore(),
      localDomain: new LocalDomainService(),
      network: new CliNetworkService(undefined, networkOptions),
    };
  }
  if (platform === "win32") {
    return {
      credentials: new WindowsCredentialStore(),
      localDomain: new WindowsLocalDomainService(),
      network: new CliNetworkService(undefined, networkOptions),
    };
  }
  return {
    credentials: new UnsupportedCredentialStore(platform),
    localDomain: new UnsupportedLocalDomainController(platform),
    network: new UnsupportedNetworkService(platform),
  };
}
