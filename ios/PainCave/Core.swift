import JavaScriptCore
import OSLog
import UIKit

/// Hosts the shared TypeScript core (out/ios/core/core.js, source: src/ios/core.ts) in JavaScriptCore.
/// A web view is frozen in the background; this context keeps running whenever iOS wakes the app for Bluetooth
/// data. Everything happens on the main thread. The interface is documented in src/ios/native.ts.
final class Core {
    private let context = JSContext()!
    private let log = Logger(subsystem: "ch.brueniger.paincave", category: "core")
    private let audio = Audio()
    private let bluetooth = Bluetooth()
    let overlay = Overlay()
    private var database: Database!
    private var timers: [Int32: Timer] = [:]
    private var nextTimer: Int32 = 1
    private var replies: [Int: (Any?, String?) -> Void] = [:]
    private var nextCall = 1

    /// Delivers an event (JSON) to the UI. Set by the web view controller.
    var sendToUI: ((String) -> Void)?
    /// Opens the share sheet with a file, pointing at a position in the web view. Set by the web view controller.
    var share: ((URL, CGPoint) -> Void)?
    var uiVisible = false {
        didSet {
            guard uiVisible, !oldValue else { return }
            invoke("visible")
        }
    }

    func start() {
        let folder = URL.applicationSupportDirectory
        let path = folder.appending(path: "paincave.db").path
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            database = try Database(path: path)
        } catch {
            fatalError("Cannot open the database: \(error)")
        }

        context.exceptionHandler = { [log] _, error in
            let stack = error?.objectForKeyedSubscript("stack")?.toString() ?? ""
            log.error("JS exception: \(error?.toString() ?? "?", privacy: .public)\n\(stack, privacy: .public)")
        }
        context.isInspectable = true
        installTimers()
        installNative(dbPath: path)

        bluetooth.onEvent = { [weak self] in self?.invoke("ble", $0) }
        audio.onClip = { [weak self] in self?.invoke("clip", $0, $1) }

        let script = Bundle.main.url(forResource: "core", withExtension: "js", subdirectory: "ios/core")!
        context.evaluateScript(try! String(contentsOf: script, encoding: .utf8), withSourceURL: script)
        bluetooth.start()
    }

    /// Call from the UI; the reply is JSON.
    func call(method: String, args: String, reply: @escaping (Any?, String?) -> Void) {
        let id = nextCall
        nextCall += 1
        replies[id] = reply
        invoke("call", id, method, args)
    }

    private func invoke(_ function: String, _ args: Any...) {
        context.objectForKeyedSubscript("paincave")?.invokeMethod(function, withArguments: args)
    }

    private func installNative(dbPath: String) {
        let defaults = UserDefaults.standard
        let native = JSValue(newObjectIn: context)!
        func set(_ name: String, _ value: Any) { native.setObject(value, forKeyedSubscript: name as NSString) }

        set("dbPath", dbPath)
        set("fake", ProcessInfo.processInfo.arguments.contains("-fake"))
        set("tickMs", defaults.integer(forKey: "tick")) // launch argument: -tick 100

        let sql: @convention(block) (String, String) -> String = { [unowned self] in database.run($0, params: $1) }
        let logLine: @convention(block) (String, String) -> Void = { [log] level, message in
            switch level {
            case "error": log.error("\(message, privacy: .public)")
            case "warn": log.warning("\(message, privacy: .public)")
            default: log.info("\(message, privacy: .public)")
            }
        }
        let reply: @convention(block) (Int, JSValue, JSValue) -> Void = { [unowned self] id, json, error in
            replies.removeValue(forKey: id)?(json.isNull ? nil : json.toString(), error.isNull ? nil : error.toString())
        }
        let emit: @convention(block) (String) -> Void = { [unowned self] in if uiVisible { sendToUI?($0) } }
        let ble: @convention(block) (String) -> Void = { [bluetooth] in bluetooth.run($0) }
        let play: @convention(block) (Int, String) -> Void = { [audio] in audio.play(clip: $0, id: $1) }
        let stopClip: @convention(block) () -> Void = { [audio] in audio.stopClip() }
        let beep: @convention(block) (Double, Double) -> Void = { [audio] in audio.beep(frequency: $0, milliseconds: $1) }
        let keepAwake: @convention(block) (Bool) -> Void = { UIApplication.shared.isIdleTimerDisabled = $0 }

        let shareFile: @convention(block) (String, String, Double, Double) -> String? = { [unowned self] name, hex, x, y in
            let file = FileManager.default.temporaryDirectory.appending(path: name)
            do {
                try Data(hex: hex).write(to: file)
                share?(file, CGPoint(x: x, y: y))
                return nil
            } catch {
                return error.localizedDescription
            }
        }

        let showOverlay: @convention(block) (JSValue) -> Void = { [overlay, audio] json in
            let glance = json.isNull ? nil : try? JSONDecoder().decode(Glance.self, from: Data(json.toString().utf8))
            audio.keepSession = glance != nil
            overlay.update(glance)
        }

        set("sql", sql)
        set("log", logLine)
        set("reply", reply)
        set("emit", emit)
        set("ble", ble)
        set("play", play)
        set("stopClip", stopClip)
        set("beep", beep)
        set("keepAwake", keepAwake)
        set("share", shareFile)
        set("overlay", showOverlay)
        context.setObject(native, forKeyedSubscript: "native" as NSString)
    }

    /// JavaScriptCore has no timers of its own.
    private func installTimers() {
        func install(_ name: String, repeats: Bool) {
            let block: @convention(block) (JSValue, JSValue) -> Int32 = { [unowned self] callback, delay in
                let id = nextTimer
                nextTimer += 1
                let ms = delay.isNumber ? max(0, delay.toDouble()) : 0
                let timer = Timer(timeInterval: ms / 1000, repeats: repeats) { [weak self] _ in
                    if !repeats { self?.timers[id] = nil }
                    callback.call(withArguments: [])
                }
                RunLoop.main.add(timer, forMode: .common)
                timers[id] = timer
                return id
            }
            context.setObject(block, forKeyedSubscript: name as NSString)
        }
        install("setTimeout", repeats: false)
        install("setInterval", repeats: true)
        let clear: @convention(block) (JSValue) -> Void = { [unowned self] id in
            if id.isNumber { timers.removeValue(forKey: id.toInt32())?.invalidate() }
        }
        context.setObject(clear, forKeyedSubscript: "clearTimeout" as NSString)
        context.setObject(clear, forKeyedSubscript: "clearInterval" as NSString)
    }
}
