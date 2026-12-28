import AppKit
import UserNotifications

private struct Notice: Decodable {
    let id: String
    let title: String
    let body: String
    let screen: String
}

// Run as a background-only app so the notification has a stable identity and no Dock tile.
private final class Agent: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private let mode = CommandLine.arguments.dropFirst().first

    func applicationWillFinishLaunching(_ notification: Notification) {
        center.delegate = self
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let mode = mode else {
            // Notification Center can launch a fresh instance to deliver a click.
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { NSApp.terminate(nil) }
            return
        }
        if mode == "authorize" {
            center.requestAuthorization(options: [.alert, .sound]) { granted, error in
                Self.finish(error == nil ? (granted ? "granted" : "denied") : "unavailable")
            }
            return
        }
        guard mode == "status" || mode == "send" else { Self.finish("unavailable") }
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional:
                if mode == "status" { Self.finish("granted") }
                self.post()
            case .notDetermined:
                Self.finish("undetermined")
            case .denied:
                Self.finish("denied")
            @unknown default:
                Self.finish("unavailable")
            }
        }
    }

    private func post() {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard let notice = try? JSONDecoder().decode(Notice.self, from: data) else { Self.finish("unavailable") }
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.userInfo = ["screen": notice.screen]
        let request = UNNotificationRequest(identifier: notice.id, content: content, trigger: nil)
        center.add(request) { error in Self.finish(error == nil ? "granted" : "unavailable") }
    }

    private static func finish(_ status: String) -> Never {
        FileHandle.standardOutput.write(Data((status + "\n").utf8))
        exit(0)
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        completion([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completion: @escaping () -> Void) {
        let screen = response.notification.request.content.userInfo["screen"] as? String
        DispatchQueue.main.async {
            if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
               let screen = screen, ["timetable", "exams", "settings"].contains(screen),
               let url = URL(string: "http://127.0.0.1:4319/" + screen) {
                NSWorkspace.shared.open(url)
            }
            completion()
            if self.mode == nil { NSApp.terminate(nil) }
        }
    }
}

private let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private let agent = Agent()
app.delegate = agent
app.run()
