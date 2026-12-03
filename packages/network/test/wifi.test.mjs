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

test("extracts the connected Wi-Fi name from Windows netsh output", () => {
  assert.equal(wifi.parseWindowsWifiSsid("    State : connected\r\n    SSID : bjut_wifi\r\n    BSSID : 00:11:22:33:44:55"), "bjut_wifi");
});

test("selects the strongest visible BJUT Wi-Fi from Windows netsh output", () => {
  const report = [
    "SSID 1 : bjut_wifi",
    "    Signal : 64%",
    "SSID 2 : bjut-sushe-5G-demo",
    "    Signal : 88%",
  ].join("\r\n");
  assert.deepEqual(wifi.selectWindowsBjutWifi(report), {
    device: null,
    ssid: "bjut-sushe-5G-demo",
    environment: "dorm",
    signalDbm: -56,
  });
});

test("returns null when no Wi-Fi interface is connected", () => {
  assert.equal(wifi.parseWifiSsid({ SPAirPortDataType: [{ spairport_airport_interfaces: [] }] }), null);
});

test("reads the structured macOS Wi-Fi report", async () => {
  const calls = [];
  const ssid = await wifi.readWifiSsid({ platform: "darwin", helperReader: async () => null, run: async (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: JSON.stringify(connectedReport), stderr: "" };
  } });

  assert.equal(ssid, "bjut-sushe-5G-pFp4");
  assert.deepEqual(calls, [{ command: "/usr/sbin/networksetup", args: ["-listallhardwareports"] }, {
    command: "/usr/sbin/system_profiler",
    args: ["-detailLevel", "basic", "-json", "SPAirPortDataType"],
  }]);
});

test("reports a failed macOS Wi-Fi query", async () => {
  await assert.rejects(
    wifi.readWifiSsid({ platform: "darwin", helperReader: async () => null, run: async () => ({ code: 1, stdout: "", stderr: "failed" }) }),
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
  await wifi.findPreferredWifi({ platform: "darwin", run: async (command, args) => {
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
    { platform: "darwin", run: async (command, args) => { calls.push({ command, args }); return { code: 0, stdout: "", stderr: "" }; } },
  );

  assert.deepEqual(calls, [{
    command: "/usr/sbin/networksetup",
    args: ["-setairportnetwork", "en0", "bjut_wifi"],
  }]);
});

test("does not expose a privacy placeholder as a network name", () => {
  const report = structuredClone(connectedReport);
  report.SPAirPortDataType[0].spairport_airport_interfaces[0].spairport_current_network_information._name = "<redacted>";
  assert.equal(wifi.parseWifiSsid(report), null);
});

test('bjut_wifi always uses wlgn, never a different networks portal', () => {
  const network=wifi.resolveNetwork({state:'captive',environment:'dorm',portalUrl:'http://10.0.0.1/a79.htm'},'bjut_wifi');
  assert.equal(network.environment,'campus');
  assert.equal(network.portalUrl,'http://wlgn.bjut.edu.cn/');
});

test('dorm SSID always uses the confirmed dorm gateway and discards campus verification', () => {
  const network = wifi.resolveNetwork({ state: 'online', environment: 'campus', portalUrl: 'http://wlgn.bjut.edu.cn/', detection: 'physical_portal' }, 'bjut-sushe-room');
  assert.equal(network.environment, 'dorm');
  assert.equal(network.portalUrl, 'http://10.21.221.98/a79.htm');
  assert.equal(network.state, 'captive');
  assert.equal(network.detection, undefined);
});

test('public Internet access cannot verify a known dorm session', () => {
  const network = wifi.resolveNetwork({ state: 'online' }, 'bjut-sushe-room');
  assert.equal(network.environment, 'dorm');
  assert.equal(network.state, 'captive');
});


test("distinguishes a redacted connected SSID from a disconnected interface", () => {
  const report = structuredClone(connectedReport);
  report.SPAirPortDataType[0].spairport_airport_interfaces[0].spairport_current_network_information._name = "<redacted>";
  assert.deepEqual(wifi.parseWifiInfo(report), { ssid: null, ssidStatus: "restricted", connected: true });
  report.SPAirPortDataType[0].spairport_airport_interfaces[0].spairport_status_information = "spairport_status_not_connected";
  assert.deepEqual(wifi.parseWifiInfo(report), { ssid: null, ssidStatus: "disconnected", connected: false });
});

test("does not turn missing interface information into a disconnect", () => {
  assert.deepEqual(wifi.parseWifiInfo({SPAirPortDataType:[]}), {ssid:null,ssidStatus:"unavailable",connected:null});
});

test("uses the lightweight link snapshot when networksetup conceals the name", async () => {
  const calls = [];
  const info = await wifi.readWifiInfo({platform:"darwin", helperReader:async()=>null, run:async(command,args)=>{
    calls.push([command,args]);
    if(args[0]==="-listallhardwareports") return {code:0,stdout:"Hardware Port: Wi-Fi\nDevice: en0",stderr:""};
    if(args[0]==="-getairportnetwork") return {code:0,stdout:"You are not associated with an AirPort network.",stderr:""};
    if(args[0]==="getsummary") return {code:0,stdout:"InterfaceType : WiFi\nLinkStatusActive : TRUE\nSSID : <redacted>",stderr:""};
    throw new Error("heavy system report must not run");
  }});
  assert.deepEqual(info,{ssid:null,ssidStatus:"restricted",connected:true});
  assert.equal(calls.length,3);
});

test("keeps the exact SSID when it is readable", async () => {
  const info = await wifi.readWifiInfo({platform:"darwin",helperReader:async()=>null,run:async(_command,args)=>({code:0,stderr:"",stdout:args[0]==="-listallhardwareports" ? "Hardware Port: Wi-Fi\nDevice: en0" : "Current Wi-Fi Network: bjut_wifi"})});
  assert.deepEqual(info,{ssid:"bjut_wifi",ssidStatus:"available",connected:true});
});

test("does not reuse a redacted SSID when the physical link is down", () => {
  assert.deepEqual(wifi.parseMacWifiSummary("InterfaceType : WiFi\nLinkStatusActive : FALSE\nSSID : <redacted>"), {ssid:null,ssidStatus:"disconnected",connected:false});
});

test("handles Windows connected and disconnected states separately", async () => {
  const get = stdout => wifi.readWifiInfo({platform:"win32",run:async()=>({code:0,stdout,stderr:""})});
  assert.deepEqual(await get("State : connected\nSSID : bjut_wifi"),{ssid:"bjut_wifi",ssidStatus:"available",connected:true});
  assert.deepEqual(await get("State : disconnected"),{ssid:null,ssidStatus:"disconnected",connected:false});
  assert.deepEqual(await get("unexpected empty report"),{ssid:null,ssidStatus:"unavailable",connected:null});
});


test("uses a freshly queried authorized helper name without guessing from the portal", async () => {
  const info = await wifi.readWifiInfo({platform:"darwin",helperReader:async()=>({authorization:"authorized",locationServicesEnabled:true,ssid:"Actual network"}),run:async()=>{throw new Error("fallback should not run");}});
  assert.deepEqual(info,{ssid:"Actual network",ssidStatus:"available",connected:true});
});

test("ignores an unauthorized helper name and preserves the system privacy state", async () => {
  const info = await wifi.readWifiInfo({platform:"darwin",helperReader:async()=>({authorization:"denied",locationServicesEnabled:true,ssid:"stale name"}),run:async(_command,args)=>({code:0,stderr:"",stdout:args[0]==="-listallhardwareports" ? "Hardware Port: Wi-Fi\nDevice: en0" : args[0]==="getsummary" ? "InterfaceType : WiFi\nLinkStatusActive : TRUE\nSSID : <redacted>" : "You are not associated with an AirPort network."})});
  assert.deepEqual(info,{ssid:null,ssidStatus:"restricted",connected:true});
});


test("an empty SSID line cannot consume the next field as the network name", () => {
  assert.deepEqual(wifi.parseMacWifiSummary("InterfaceType : WiFi\nLinkStatusActive : TRUE\nSSID : \nSecurity : NONE"), {ssid:null,ssidStatus:"unavailable",connected:true});
});
