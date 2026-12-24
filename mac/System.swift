import Foundation
import ServiceManagement
import UserNotifications

// Short command-line jobs for the local service. They run in this binary so
// macOS shows them as OK Harness, and they never open a window.
enum SystemJobs {
    static let agent = "io.github.khyronlu.ok-harness.service.plist"

    static func run(_ args: [String]) -> Bool {
        guard args.count > 1 else { return false }
        switch args[1] {
        case "--serve": serve()
        case "--notify": notify()
        case "--notify-status": print(permission())
        case "--login": print(login(args.count > 2 ? args[2] : "status"))
        default: return false
        }
        return true
    }

    static func environment(_ root: URL) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = root.path + ":/opt/homebrew/bin:/usr/local/bin:" + NSHomeDirectory() + "/.local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
        return env
    }

    // Started by launchd after login. The service detaches itself.
    private static func serve() {
        guard let root = Bundle.main.resourceURL else { exit(1) }
        let task = Process()
        task.executableURL = root.appendingPathComponent("node")
        task.arguments = [root.appendingPathComponent("server/main.mjs").path, "--start"]
        task.currentDirectoryURL = root
        task.environment = environment(root)
        do { try task.run() } catch { exit(1) }
        task.waitUntilExit()
        exit(task.terminationStatus)
    }

    static func permission() -> String {
        let done = DispatchSemaphore(value: 0)
        var result = "error"
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .notDetermined: result = "ask"
            case .denied: result = "denied"
            default: result = "allowed"
            }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 5)
        return result
    }

    private struct Notice: Decodable { let id: String; let title: String; let body: String }

    // Never asks for permission here: only the visible app does that.
    private static func notify() {
        let input = FileHandle.standardInput.readData(ofLength: 4096)
        guard let notice = try? JSONDecoder().decode(Notice.self, from: input), permission() == "allowed" else {
            print("skipped")
            return
        }
        let content = UNMutableNotificationContent()
        content.title = String(notice.title.prefix(80))
        content.body = String(notice.body.prefix(160))
        content.sound = .default
        content.threadIdentifier = notice.id
        content.userInfo = ["room": notice.id]
        let done = DispatchSemaphore(value: 0)
        var result = "error"
        // One conversation keeps one notification: the newest.
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil)) { error in
            if error == nil { result = "sent" }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 5)
        print(result)
    }

    private static func login(_ action: String) -> String {
        let service = SMAppService.agent(plistName: agent)
        do {
            if action == "on" { try service.register() }
            if action == "off" { try service.unregister() }
        } catch {
            if service.status != .requiresApproval { return "error" }
        }
        switch service.status {
        case .enabled: return "enabled"
        case .requiresApproval: return "approval"
        default: return "off"
        }
    }
}
