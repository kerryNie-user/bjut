import assert from "node:assert/strict";
import { test } from "node:test";

import * as wifi from "../src/wifi.mjs";

const connectedReport = {
  SPAirPortDataType: [{
    spairport_airport_interfaces: [{
      spairport_status_information: "spairport_status_connected",
      spairport_current_network_information: { _name: "bjut-sushe-5G-pFp4" },
    }],
  }],
};

test("extracts the connected Wi-Fi name from the macOS system report", () => {
  assert.equal(wifi.parseWifiSsid(connectedReport), "bjut-sushe-5G-pFp4");
});

test("returns null when no Wi-Fi interface is connected", () => {
  assert.equal(wifi.parseWifiSsid({ SPAirPortDataType: [{ spairport_airport_interfaces: [] }] }), null);
});

test("reads the structured macOS Wi-Fi report", async () => {
  const calls = [];
  const ssid = await wifi.readWifiSsid({ run: async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: JSON.stringify(connectedReport), stderr: "" };
  } });

  assert.equal(ssid, "bjut-sushe-5G-pFp4");
  assert.deepEqual(calls, [{
    command: "/usr/sbin/system_profiler",
    args: ["-detailLevel", "basic", "-json", "SPAirPortDataType"],
  }]);
});

test("reports a failed macOS Wi-Fi query", async () => {
  await assert.rejects(
    wifi.readWifiSsid({ run: async () => ({ code: 1, stdout: "", stderr: "failed" }) }),
    /无法读取当前 Wi-Fi 信息：failed/,
  );
});

test("selects the strongest visible BJUT Wi-Fi", () => {
  const report = {
    SPAirPortDataType: [{ spairport_airport_interfaces: [{
      _name: "en0",
      spairport_airport_other_local_wireless_networks: [
        { _name: "bjut_wifi", spairport_signal_noise: "-67 dBm / -98 dBm" },
        { _name: "unrelated", spairport_signal_noise: "-20 dBm / -90 dBm" },
        { _name: "bjut-sushe-5G-pFp4", spairport_signal_noise: "-42 dBm / -96 dBm" },
      ],
    }] }],
  };

  assert.deepEqual(wifi.selectBjutWifi?.(report), {
    device: "en0",
    ssid: "bjut-sushe-5G-pFp4",
    environment: "dorm",
    signalDbm: -42,
  });
});

test("uses the full Wi-Fi report only when scanning candidate networks", async () => {
  const calls = [];
  await wifi.findPreferredWifi({ run: async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: JSON.stringify({ SPAirPortDataType: [] }), stderr: "" };
  } });

  assert.deepEqual(calls, [{
    command: "/usr/sbin/system_profiler",
    args: ["-detailLevel", "full", "-json", "SPAirPortDataType"],
  }]);
});

test("joins the selected Wi-Fi through macOS networksetup", async () => {
  const calls = [];
  await wifi.connectWifi?.(
    { device: "en0", ssid: "bjut_wifi", environment: "campus", signalDbm: -40 },
    { run: async (command, args) => { calls.push({ command, args }); return { code: 0, stdout: "", stderr: "" }; } },
  );

  assert.deepEqual(calls, [{
    command: "/usr/sbin/networksetup",
    args: ["-setairportnetwork", "en0", "bjut_wifi"],
  }]);
});
