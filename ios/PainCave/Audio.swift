import AVFoundation
import OSLog

/// Coach clips and block beeps. Plays over other apps' audio (a video keeps running, just quieter), also in the background.
final class Audio: NSObject, AVAudioPlayerDelegate {
    var onClip: ((Int, String) -> Void)? // clip number, "playing" | "ended"

    /// The overlay only opens by itself while the app has an active playback session. Held without lowering other apps.
    var keepSession = false {
        didSet { if keepSession != oldValue && clip == nil && beeps.isEmpty { rest() } }
    }

    private let log = Logger(subsystem: "ch.brueniger.paincave", category: "audio")
    private var clip: (number: Int, player: AVAudioPlayer)?
    private var beeps: Set<AVAudioPlayer> = []
    private var release: DispatchWorkItem?

    func play(clip number: Int, id: String) {
        clip?.player.stop()
        clip = nil
        do {
            guard let url = Bundle.main.url(forResource: id, withExtension: "ogg", subdirectory: "ios/web/voice") else {
                throw CocoaError(.fileNoSuchFile)
            }
            let player = try AVAudioPlayer(data: Self.decode(url))
            player.delegate = self
            try activate()
            clip = (number, player)
            guard player.play() else { throw CocoaError(.featureUnsupported) }
            // Never call back into JavaScript while it is still in play()
            DispatchQueue.main.async { self.onClip?(number, "playing") }
        } catch {
            log.error("clip \(id, privacy: .public): \(error, privacy: .public)")
            clip = nil
            DispatchQueue.main.async { self.onClip?(number, "ended") }
        }
    }

    func stopClip() {
        clip?.player.stop()
        clip = nil
        releaseSoon()
    }

    func beep(frequency: Double, milliseconds: Double) {
        do {
            let player = try AVAudioPlayer(data: Self.tone(frequency: frequency, seconds: milliseconds / 1000))
            player.delegate = self
            try activate()
            beeps.insert(player)
            player.play()
        } catch {
            log.error("beep: \(error, privacy: .public)")
        }
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        beeps.remove(player)
        if let current = clip, current.player === player {
            clip = nil
            onClip?(current.number, "ended")
        }
        releaseSoon()
    }

    private func activate() throws {
        release?.cancel()
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, options: [.mixWithOthers, .duckOthers])
        try session.setActive(true)
    }

    /// Gives other apps their full volume back once nothing has played for a moment.
    private func releaseSoon() {
        release?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, clip == nil, beeps.isEmpty else { return }
            rest()
        }
        release = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8, execute: work)
    }

    private func rest() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
            guard keepSession else { return }
            try session.setCategory(.playback, options: .mixWithOthers)
            try session.setActive(true)
        } catch {
            log.error("session: \(error, privacy: .public)")
        }
    }

    /// AVAudioPlayer opens the Ogg/Opus clips but refuses to play them; AVAudioFile decodes them.
    private static func decode(_ url: URL) throws -> Data {
        let file = try AVAudioFile(forReading: url)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        try file.read(into: buffer)
        guard let mono = buffer.floatChannelData?[0] else { throw CocoaError(.fileReadCorruptFile) }
        return wav(UnsafeBufferPointer(start: mono, count: Int(buffer.frameLength)), rate: file.processingFormat.sampleRate)
    }

    /// A decaying sine (same sound as the desktop's Web Audio beep).
    private static func tone(frequency: Double, seconds: Double) -> Data {
        let rate = 44100.0
        let samples = (0..<Int(rate * seconds)).map { i in
            let t = Double(i) / rate
            return Float(sin(2 * .pi * frequency * t) * 0.25 * pow(0.0004, t / seconds))
        }
        return wav(samples, rate: rate)
    }

    /// A 16-bit mono WAV file.
    private static func wav(_ samples: some Collection<Float>, rate: Double) -> Data {
        var data = Data(capacity: 44 + samples.count * 2)
        func append<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        data.append(contentsOf: "RIFF".utf8)
        append(UInt32(36 + samples.count * 2))
        data.append(contentsOf: "WAVEfmt ".utf8)
        append(UInt32(16)); append(UInt16(1)); append(UInt16(1))
        append(UInt32(rate)); append(UInt32(rate) * 2); append(UInt16(2)); append(UInt16(16))
        data.append(contentsOf: "data".utf8)
        append(UInt32(samples.count * 2))
        for sample in samples { append(Int16(max(-1, min(1, sample)) * Float(Int16.max))) }
        return data
    }
}
