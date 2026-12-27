import { describe, expect, it, vi } from "vitest";

import {
  parseDefaultInterface,
  parseIpconfigValue,
  resolveMacJwglRoute,
  resolveWindowsJwglRoute,
} from "./physical-transport.js";

describe("physical JWGL route", () => {
  it("uses Windows physical adapter DNS, not the TUN adapter", async () => {
    const run = vi.fn(async (_command: string, _args: readonly string[]) =>
      JSON.stringify({
        localAddress: "10.24.1.8",
        dnsServers: ["fe80::1", "10.21.200.28"],
      }));
    const resolver = {
      setServers: vi.fn(),
      setLocalAddress: vi.fn(),
      resolve4: async () => ["172.21.94.12"],
    };
    await expect(resolveWindowsJwglRoute({ run, resolver })).resolves.toEqual({
      localAddress: "10.24.1.8",
      remoteAddress: "172.21.94.12",
    });
    expect(resolver.setLocalAddress).toHaveBeenCalledWith("10.24.1.8");
    expect(resolver.setServers).toHaveBeenCalledWith(["10.21.200.28"]);
    expect(run.mock.calls[0]?.[1].at(-1)).toMatch(/Native 802\.11/);
  });
  it("reports missing Windows physical network rather than silently using a proxy", async () => {
    await expect(
      resolveWindowsJwglRoute({ run: async () => "null" }),
    ).rejects.toThrow();
  });
  it("parses the physical interface and DHCP values behind a TUN route", () => {
    expect(
      parseDefaultInterface("gateway: 10.24.63.254\ninterface: en0\n"),
    ).toBe("en0");
    expect(parseIpconfigValue("10.24.46.119\n")).toBe("10.24.46.119");
    expect(parseIpconfigValue("\n")).toBeNull();
  });

  it("resolves the real JWGL address through the physical DHCP DNS", async () => {
    const run = vi.fn(async (command: string, args: readonly string[]) => {
      if (command === "/sbin/route") return "interface: en0\n";
      if (args[0] === "getifaddr") return "10.24.46.119\n";
      return "10.21.200.28\n";
    });
    const resolver = {
      setServers: vi.fn(),
      setLocalAddress: vi.fn(),
      resolve4: vi.fn(async () => ["172.21.94.12"]),
    };

    await expect(resolveMacJwglRoute({ run, resolver })).resolves.toEqual({
      localAddress: "10.24.46.119",
      remoteAddress: "172.21.94.12",
    });
    expect(resolver.setServers).toHaveBeenCalledWith(["10.21.200.28"]);
    expect(resolver.setLocalAddress).toHaveBeenCalledWith("10.24.46.119");
    expect(resolver.resolve4).toHaveBeenCalledWith("jwglxt.bjut.edu.cn");
  });
});
