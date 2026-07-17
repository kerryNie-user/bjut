import assert from "node:assert/strict";
import { test } from "node:test";

import { parseWifiSsid, readWifiSsid } from "../src/wifi.mjs";

const connectedReport = {
  SPAirPortDataType: [{
    spairport_airport_interfaces: [{
      spairport_status_information: "spairport_status_connected",
      spairport_current_network_information: { _name: "bjut-sushe-5G-pFp4" },
    }],
  }],
};

test("extracts the connected Wi-Fi name from the macOS system report", () => {
  assert.equal(parseWifiSsid(connectedReport), "bjut-sushe-5G-pFp4");
});

test("returns null when no Wi-Fi interface is connected", () => {
  assert.equal(parseWifiSsid({ SPAirPortDataType: [{ spairport_airport_interfaces: [] }] }), null);
});

test("reads the structured macOS Wi-Fi report", async () => {
  const calls = [];
  const ssid = await readWifiSsid({ run: async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: JSON.stringify(connectedReport), stderr: "" };
  } });

  assert.equal(ssid, "bjut-sushe-5G-pFp4");
  assert.deepEqual(calls, [{ command: "/usr/sbin/system_profiler", args: ["-json", "SPAirPortDataType"] }]);
});

test("reports a failed macOS Wi-Fi query", async () => {
  await assert.rejects(
    readWifiSsid({ run: async () => ({ code: 1, stdout: "", stderr: "failed" }) }),
    /无法读取当前 Wi-Fi 信息：failed/,
  );
});
