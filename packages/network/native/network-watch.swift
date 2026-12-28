import AppKit
import CoreGraphics
import Darwin
import Dispatch
import Foundation
import SystemConfiguration

// Subscribe to power and network events without looking up the SSID or changing Wi-Fi.
private let debounceMilliseconds = 250
private let wakeDelay: DispatchTimeInterval = .seconds(3)

private func emit(_ event: [String: Any]) {
    guard let encoded = try? JSONSerialization.data(withJSONObject: event, options: [.sortedKeys]) else { return }
    var bytes = Array(encoded)
    bytes.append(10)
    bytes.withUnsafeBytes { buffer in
        var offset = 0
        while offset < buffer.count {
            let written = Darwin.write(STDOUT_FILENO, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
            if written > 0 { offset += written; continue }
            if written < 0 && errno == EINTR { continue }
            // An exited parent closes the pipe. Exit quietly instead of running
            // an orphan watcher; write(2) also avoids stdio buffering delays.
            if written < 0 && errno == EPIPE { exit(0) }
            exit(1)
        }
    }
}

private struct WiFiInventory: Equatable {
    var interfaces: Set<String>
    var services: Set<String>

    static func read() -> WiFiInventory {
        var interfaces = Set<String>()
        if let available = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] {
            for interface in available where SCNetworkInterfaceGetInterfaceType(interface) == kSCNetworkInterfaceTypeIEEE80211 {
                if let name = SCNetworkInterfaceGetBSDName(interface) as String? { interfaces.insert(name) }
            }
        }
        var services = Set<String>()
        if let preferences = SCPreferencesCreate(nil, "BJUT Network Watch" as CFString, nil),
           let available = SCNetworkServiceCopyAll(preferences) as? [SCNetworkService] {
            for service in available {
                guard let interface = SCNetworkServiceGetInterface(service),
                      let name = SCNetworkInterfaceGetBSDName(interface) as String?,
                      interfaces.contains(name) else { continue }
                if let identifier = SCNetworkServiceGetServiceID(service) as String? { services.insert(identifier) }
            }
        }
        return WiFiInventory(interfaces: interfaces, services: services)
    }

    func containsStateKey(_ key: String) -> Bool {
        let parts = key.split(separator: "/").map(String.init)
        guard parts.count == 5, parts[0] == "State:", parts[1] == "Network" else { return false }
        let stateKinds: Set<String> = ["Link", "AirPort", "IPv4", "IPv6", "DNS"]
        guard stateKinds.contains(parts[4]) else { return false }
        if parts[2] == "Interface" { return interfaces.contains(parts[3]) }
        if parts[2] == "Service" { return services.contains(parts[3]) }
        return false
    }
}

// Keep screen sleep separate from system sleep. A closed lid with an active
// external display is still a working desktop.
private struct PowerState {
    private(set) var sleeping = false

    mutating func sleep() -> Bool {
        guard !sleeping else { return false }
        sleeping = true
        return true
    }

    mutating func wake(activeDisplay: Bool) -> Bool {
        guard sleeping, activeDisplay else { return false }
        sleeping = false
        return true
    }
}

private func hasActiveDisplay() -> Bool {
    var count: UInt32 = 0
    return CGGetActiveDisplayList(0, nil, &count) == .success && count > 0
}

private final class NetworkWatcher: NSObject {
    private var store: SCDynamicStore?
    private var inventory = WiFiInventory(interfaces: [], services: [])
    private var power = PowerState()
    private var pending: DispatchWorkItem?
    private var signals: [DispatchSourceSignal] = []
    private var parentExit: DispatchSourceProcess?

    func start() -> Bool {
        let parentPID = getppid()
        if parentPID <= 1 { exit(0) }
        let parentExit = DispatchSource.makeProcessSource(identifier: parentPID, eventMask: .exit, queue: .main)
        parentExit.setEventHandler { exit(0) }
        parentExit.resume()
        self.parentExit = parentExit
        // The parent may have exited between reading its PID and registration.
        if getppid() != parentPID { exit(0) }
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        for name in [NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification] {
            center.addObserver(self, selector: #selector(didWake), name: name, object: nil)
        }
        if ProcessInfo.processInfo.environment["BJUT_NETWORK_SLEEPING"] == "1" {
            _ = power.sleep()
        } else {
            inventory = WiFiInventory.read()
        }
        var context = SCDynamicStoreContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        let callback: SCDynamicStoreCallBack = { _, keys, info in
            guard let info else { return }
            let watcher = Unmanaged<NetworkWatcher>.fromOpaque(info).takeUnretainedValue()
            watcher.receive(keys as? [String] ?? [])
        }
        guard let store = SCDynamicStoreCreate(nil, "cn.edu.bjut.network.watch" as CFString, callback, &context) else { return false }
        self.store = store
        let keys = ["State:/Network/Global/DNS", "State:/Network/Interface"]
        let patterns = [
            "State:/Network/Interface/[^/]+/(Link|AirPort|IPv4|IPv6|DNS)",
            "State:/Network/Service/[^/]+/(IPv4|IPv6|DNS)",
            "Setup:/Network/Service/[^/]+/Interface",
            "Setup:/Network/Service/[^/]+/(IPv4|IPv6|DNS)",
        ]
        guard SCDynamicStoreSetNotificationKeys(store, keys as CFArray, patterns as CFArray),
              SCDynamicStoreSetDispatchQueue(store, DispatchQueue.main) else { return false }
        installSignalHandlers()
        emit(["event": "ready", "interfaces": inventory.interfaces.sorted(), "debounceMs": debounceMilliseconds,
              "sleeping": power.sleeping])
        // A restarted watcher may have missed the actual wake notification.
        if power.sleeping { scheduleWake() }
        return true
    }

    @objc private func willSleep(_ notification: Notification) {
        pending?.cancel()
        pending = nil
        if power.sleep() { emit(["event": "sleep"]) }
    }

    @objc private func didWake(_ notification: Notification) {
        scheduleWake()
    }

    private func scheduleWake() {
        guard power.sleeping, pending == nil else { return }
        // Wait for the desktop and network to settle. Short maintenance wakes
        // either return to sleep before this runs or have no active display.
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.pending = nil
            guard self.power.wake(activeDisplay: hasActiveDisplay()) else { return }
            self.inventory = WiFiInventory.read()
            emit(["event": "wake"])
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + wakeDelay, execute: work)
    }

    private func receive(_ keys: [String]) {
        guard !power.sleeping else { return }
        var relevant = false
        let oldInventory = inventory
        // Update hardware/service membership only in response to a notification,
        // not on a timer. Re-reading also covers a newly created Wi-Fi service.
        if keys.contains(where: { $0 == "State:/Network/Interface" || $0.hasPrefix("Setup:/Network/Service/") || $0.hasSuffix("/AirPort") }) {
            inventory = WiFiInventory.read()
            relevant = inventory != oldInventory
        }
        for key in keys {
            if inventory.containsStateKey(key) || oldInventory.containsStateKey(key) { relevant = true }
            // Global DNS can change independently of the Wi-Fi service record
            // (including proxy/VPN setup). Keep that signal for status refresh.
            if key == "State:/Network/Global/DNS" && !inventory.interfaces.isEmpty { relevant = true }
            if key.hasPrefix("Setup:/Network/Service/") {
                let parts = key.split(separator: "/").map(String.init)
                if parts.count == 5 && (inventory.services.contains(parts[3]) || oldInventory.services.contains(parts[3])) { relevant = true }
            }
        }
        guard relevant, pending == nil else { return }
        // Coalesce each burst into one event. A fixed window avoids starvation
        // when a service emits a sustained series of configuration updates.
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.power.sleeping else { return }
            self.pending = nil
            emit(["event": "network-change"])
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(debounceMilliseconds), execute: work)
    }

    private func installSignalHandlers() {
        signal(SIGPIPE, SIG_IGN)
        for value in [SIGTERM, SIGINT] {
            signal(value, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: value, queue: .main)
            source.setEventHandler { [weak self] in
                self?.pending?.cancel()
                if let store = self?.store { SCDynamicStoreSetDispatchQueue(store, nil) }
                exit(0)
            }
            source.resume()
            signals.append(source)
        }
    }
}

if CommandLine.arguments.contains("--self-test") {
    let inventory = WiFiInventory(interfaces: ["en0"], services: ["WIFI-SERVICE"])
    let accepted = ["State:/Network/Interface/en0/Link", "State:/Network/Interface/en0/AirPort", "State:/Network/Interface/en0/IPv4", "State:/Network/Interface/en0/IPv6", "State:/Network/Interface/en0/DNS", "State:/Network/Service/WIFI-SERVICE/DNS"]
    let rejected = ["State:/Network/Interface/utun3/IPv4", "State:/Network/Interface/en3/Link", "State:/Network/Service/VPN-SERVICE/DNS", "Setup:/Network/Interface/en0/AirPort", "State:/Network/Interface/en0/Unknown"]
    guard accepted.allSatisfy(inventory.containsStateKey), rejected.allSatisfy({ !inventory.containsStateKey($0) }) else { exit(1) }
    var power = PowerState()
    let transitions = [
        !power.wake(activeDisplay: true), power.sleep(), !power.sleep(),
        !power.wake(activeDisplay: false), power.sleeping, power.wake(activeDisplay: true),
        !power.wake(activeDisplay: true), !power.sleeping,
    ]
    guard transitions.allSatisfy({ $0 }) else { exit(1) }
    emit(["event": "self-test-passed", "cases": accepted.count + rejected.count + transitions.count])
} else if CommandLine.arguments.count == 1 {
    let watcher = NetworkWatcher()
    guard watcher.start() else {
        FileHandle.standardError.write(Data("无法订阅 macOS 网络状态通知：\(String(cString: SCErrorString(SCError())))\n".utf8))
        exit(1)
    }
    withExtendedLifetime(watcher) { CFRunLoopRun() }
} else {
    FileHandle.standardError.write(Data("用法：network-watch [--self-test]\n".utf8))
    exit(2)
}
