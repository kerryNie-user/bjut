import AppKit

final class Installer: NSObject, NSApplicationDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 226),
                          styleMask: [.titled], backing: .buffered, defer: false)
    let status = NSTextField(labelWithString: "正在准备运行环境")
    let task = Process()
    let output = Pipe()
    let errors = Pipe()

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "安装 BJUT"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.frame = NSRect(x: 164, y: 151, width: 72, height: 72)
        let title = NSTextField(labelWithString: "正在安装 BJUT")
        title.font = .systemFont(ofSize: 19, weight: .semibold)
        title.frame = NSRect(x: 12, y: 112, width: 376, height: 27)
        title.alignment = .center
        let bar = NSProgressIndicator(frame: NSRect(x: 52, y: 74, width: 296, height: 20))
        bar.style = .bar
        bar.isIndeterminate = true
        bar.startAnimation(nil)
        status.frame = NSRect(x: 8, y: 34, width: 384, height: 24)
        status.textColor = .secondaryLabelColor
        status.alignment = .center
        for view in [icon, title, bar, status] { window.contentView?.addSubview(view) }
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
        task.executableURL = contents.appendingPathComponent("Helpers/bjut-server")
        task.arguments = [CommandLine.arguments.contains("--update") ? "--install-no-open" : "--install", contents.appendingPathComponent("Resources").path]
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        environment.removeValue(forKey: "GRADE_ARCHIVE_DATABASE")
        task.environment = environment
        task.standardOutput = output
        task.standardError = errors
        output.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            guard let text = String(data: data, encoding: .utf8)?.split(separator: "\n").last else { return }
            DispatchQueue.main.async { self.status.stringValue = String(text) }
        }
        task.terminationHandler = { task in
            let result = String(data: self.errors.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)
            DispatchQueue.main.async {
                if task.terminationStatus == 0 { NSApp.terminate(nil) }
                else { self.fail(result ?? "请重新打开安装器。") }
            }
        }
        do { try task.run() }
        catch { fail(error.localizedDescription) }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        task.isRunning ? .terminateCancel : .terminateNow
    }

    func fail(_ message: String) {
        window.orderOut(nil)
        let alert = NSAlert()
        alert.messageText = "BJUT 安装提示"
        alert.informativeText = message
        alert.addButton(withTitle: "关闭")
        alert.runModal()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = Installer()
app.delegate = delegate
app.setActivationPolicy(CommandLine.arguments.contains("--update") ? .accessory : .regular)
app.run()
