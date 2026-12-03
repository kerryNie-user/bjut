import AppKit
import CoreLocation
import CoreWLAN
import Foundation

// This helper only asks permission to read the Wi-Fi identity. It never starts
// location updates, stores coordinates, changes Wi-Fi, or writes a cached SSID.
func authorizationName(_ status: CLAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: return "notDetermined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    case .authorizedAlways, .authorizedWhenInUse: return "authorized"
    @unknown default: return "unknown"
    }
}

func snapshot(_ manager: CLLocationManager) -> [String: Any] {
    let authorization = authorizationName(manager.authorizationStatus)
    let enabled = CLLocationManager.locationServicesEnabled()
    // Do not probe identity before permission has been explicitly granted.
    let interface = authorization == "authorized" && enabled ? CWWiFiClient.shared().interface() : nil
    return [
        "authorization": authorization,
        "locationServicesEnabled": enabled,
        "ssid": interface?.ssid() as Any? ?? NSNull(),
        "interface": interface?.interfaceName as Any? ?? NSNull(),
    ]
}

func printSnapshot(_ manager: CLLocationManager) {
    if let data = try? JSONSerialization.data(withJSONObject: snapshot(manager), options: [.sortedKeys]),
       let output = String(data: data, encoding: .utf8) {
        print(output)
    }
}

// CoreLocation's initial authorization belongs to an initialized app session.
// A bare command-line CLLocationManager may initially report notDetermined even
// when this app is already authorized. LaunchServices starts this read-only mode;
// keep its main run loop alive until that initial state has been delivered.
final class StatusApp: NSObject, NSApplicationDelegate, CLLocationManagerDelegate {
    private var manager: CLLocationManager!
    private var timer: Timer?
    private var deadline = Date()
    private var finished = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        deadline = Date().addingTimeInterval(2)
        manager = CLLocationManager()
        manager.delegate = self
        timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            self?.finishWhenReady()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        finishWhenReady()
    }

    private func finishWhenReady() {
        guard !finished, manager != nil else { return }
        guard manager.authorizationStatus != .notDetermined || Date() >= deadline else { return }
        finished = true
        timer?.invalidate()
        printSnapshot(manager)
        fflush(stdout)
        NSApp.terminate(nil)
    }
}

final class AuthorizationApp: NSObject, NSApplicationDelegate, CLLocationManagerDelegate {
    private var manager: CLLocationManager!
    private var window: NSWindow!
    private var statusLabel: NSTextField!
    private var authorizeButton: NSButton!

    func applicationDidFinishLaunching(_ notification: Notification) {
        manager = CLLocationManager()
        manager.delegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 230),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "BJUT Wi-Fi 名称"
        window.center()
        let explanation = NSTextField(wrappingLabelWithString: "macOS 要求定位授权后才能读取真实 Wi-Fi 名称。BJUT 仅读取网络名称，不采集、上传或保存地理位置。")
        explanation.frame = NSRect(x: 24, y: 150, width: 432, height: 52)
        statusLabel = NSTextField(wrappingLabelWithString: "")
        statusLabel.frame = NSRect(x: 24, y: 75, width: 432, height: 62)
        authorizeButton = NSButton(title: "允许读取 Wi-Fi 名称", target: self, action: #selector(requestAuthorization))
        authorizeButton.bezelStyle = .rounded
        authorizeButton.frame = NSRect(x: 24, y: 22, width: 220, height: 34)
        let closeButton = NSButton(title: "关闭", target: self, action: #selector(close))
        closeButton.bezelStyle = .rounded
        closeButton.frame = NSRect(x: 356, y: 22, width: 100, height: 34)
        for view in [explanation, statusLabel!, authorizeButton!, closeButton] {
            window.contentView?.addSubview(view)
        }
        refresh()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func requestAuthorization() {
        // Only this button, never --status or background startup, requests access.
        manager.requestWhenInUseAuthorization()
        refresh()
    }

    private func refresh() {
        guard manager != nil, statusLabel != nil else { return }
        let value = snapshot(manager)
        let authorization = value["authorization"] as? String ?? "unknown"
        if value["locationServicesEnabled"] as? Bool == false {
            statusLabel.stringValue = "系统定位服务未开启。请在系统设置的“隐私与安全性 → 定位服务”中开启后重试。"
            authorizeButton.isEnabled = false
        } else if authorization == "authorized" {
            statusLabel.stringValue = (value["ssid"] as? String).map { "已授权，当前 Wi-Fi：\($0)\n可以返回 BJUT 页面刷新网络信息。" } ?? "已授权，但当前未读取到 Wi-Fi 名称。请确认 Wi-Fi 已连接后重试。"
            authorizeButton.isEnabled = false
        } else if authorization == "denied" || authorization == "restricted" {
            statusLabel.stringValue = "读取权限未获允许。请在系统设置的“隐私与安全性 → 定位服务”中检查 BJUT Wi-Fi。"
            authorizeButton.isEnabled = false
        } else {
            statusLabel.stringValue = "尚未获得读取权限。点击下方按钮后，macOS 会显示定位授权提示。"
            authorizeButton.isEnabled = true
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { refresh() }
    func applicationDidBecomeActive(_ notification: Notification) { refresh() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    @objc private func close() { NSApp.terminate(nil) }
}

if CommandLine.arguments.contains("--status") {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = StatusApp()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
} else if CommandLine.arguments.contains("--authorize") {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let delegate = AuthorizationApp()
    app.delegate = delegate
    withExtendedLifetime(delegate) { app.run() }
} else {
    FileHandle.standardError.write(Data("用法：BJUTWifiHelper --status | --authorize\n".utf8))
    exit(2)
}
