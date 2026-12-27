import AVKit
import OSLog
import UIKit

/// What the overlay shows. Computed in src/core/glance.ts.
struct Glance: Decodable, Equatable {
    struct Note: Decodable, Equatable {
        let text: String
        let tone: String
    }

    let hr: Int?
    let hrStale: Bool
    let zone: Int
    let watts: Int?
    let off: String? // "low" or "high" while off target
    let time: String
    let note: Note?
}

/// Power and heart rate in a picture-in-picture window. During a ride it opens by itself when the rider switches
/// to another app and closes when they come back; its X hides it until the next switch. The ride never depends on it.
final class Overlay: NSObject {
    private let log = Logger(subsystem: "ch.brueniger.paincave", category: "overlay")
    private let screen = OverlayScreen()
    private var pip: AVPictureInPictureController?

    /// Lies unseen behind the UI; iPadOS lifts the picture out of it.
    var view: UIView { screen }

    /// nil: no ride.
    func update(_ glance: Glance?) {
        guard let glance else {
            pip?.stopPictureInPicture()
            pip = nil
            return
        }
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        screen.show(glance) // even if unchanged: iPadOS may have dropped the last frame
        if pip == nil {
            let controller = AVPictureInPictureController(contentSource: screen.source(self))
            controller.delegate = self
            controller.requiresLinearPlayback = true // no skip buttons
            controller.canStartPictureInPictureAutomaticallyFromInline = true
            pip = controller
        }
    }

    /// iPadOS ignores this until the app is active again.
    func dismiss() { pip?.stopPictureInPicture() }
}

extension Overlay: AVPictureInPictureControllerDelegate {
    func pictureInPictureController(_ controller: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        log.error("overlay did not open: \(error, privacy: .public)")
    }

    func pictureInPictureController(_ controller: AVPictureInPictureController,
                                    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler done: @escaping (Bool) -> Void) {
        done(true)
    }
}

/// To iPadOS the overlay is a live video that always plays. Its pause button does nothing: a ride pauses when the
/// rider stops pedaling, and iPadOS may "pause" the picture for reasons of its own.
extension Overlay: AVPictureInPictureSampleBufferPlaybackDelegate {
    func pictureInPictureController(_ controller: AVPictureInPictureController, setPlaying playing: Bool) {
        controller.invalidatePlaybackState()
    }

    func pictureInPictureControllerTimeRangeForPlayback(_ controller: AVPictureInPictureController) -> CMTimeRange {
        CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
    }

    func pictureInPictureControllerIsPlaybackPaused(_ controller: AVPictureInPictureController) -> Bool { false }

    func pictureInPictureController(_ controller: AVPictureInPictureController, didTransitionToRenderSize size: CMVideoDimensions) {}

    func pictureInPictureController(_ controller: AVPictureInPictureController, skipByInterval interval: CMTime,
                                    completion: @escaping () -> Void) { completion() }
}

#if targetEnvironment(simulator)
/// The simulator shows video frames in picture-in-picture as a black box (iOS 26.5), but not views. This variant has
/// the same picture and behaviour, except that it has no X: a tap leads back to the app.
private final class OverlayScreen: UIView {
    private final class Picture: UIView {
        var glance: Glance? { didSet { setNeedsDisplay() } }
        override func draw(_ rect: CGRect) {
            if let glance, let context = UIGraphicsGetCurrentContext() { OverlayPicture.draw(glance, in: context, size: bounds.size) }
        }
    }

    private let picture = Picture()

    func show(_ glance: Glance) { picture.glance = glance }

    func source(_ delegate: AVPictureInPictureSampleBufferPlaybackDelegate) -> AVPictureInPictureController.ContentSource {
        let content = AVPictureInPictureVideoCallViewController()
        content.preferredContentSize = CGSize(width: OverlayPicture.side, height: OverlayPicture.side)
        picture.contentMode = .redraw
        picture.frame = content.view.bounds
        picture.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        content.view.addSubview(picture)
        return .init(activeVideoCallSourceView: self, contentViewController: content)
    }
}
#else
private final class OverlayScreen: UIView {
    private static let pixels = 600
    private let log = Logger(subsystem: "ch.brueniger.paincave", category: "overlay")

    override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    private var display: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer }

    func source(_ delegate: AVPictureInPictureSampleBufferPlaybackDelegate) -> AVPictureInPictureController.ContentSource {
        .init(sampleBufferDisplayLayer: display, playbackDelegate: delegate)
    }

    func show(_ glance: Glance) {
        let renderer = display.sampleBufferRenderer
        if renderer.status == .failed || renderer.requiresFlushToResumeDecoding { renderer.flush() }
        do {
            renderer.enqueue(try Self.frame(glance))
        } catch {
            log.error("frame: \(error, privacy: .public)")
        }
    }

    private static func frame(_ glance: Glance) throws -> CMSampleBuffer {
        var created: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:], kCVPixelBufferCGBitmapContextCompatibilityKey: true] as CFDictionary
        CVPixelBufferCreate(nil, pixels, pixels, kCVPixelFormatType_32BGRA, options, &created)
        guard let buffer = created else { throw CocoaError(.featureUnsupported) }

        CVPixelBufferLockBaseAddress(buffer, [])
        let context = CGContext(
            data: CVPixelBufferGetBaseAddress(buffer), width: pixels, height: pixels, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        )
        if let context {
            context.translateBy(x: 0, y: CGFloat(pixels))
            context.scaleBy(x: 1, y: -1)
            UIGraphicsPushContext(context)
            OverlayPicture.draw(glance, in: context, size: CGSize(width: pixels, height: pixels))
            UIGraphicsPopContext()
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])

        let sample = try CMSampleBuffer(
            imageBuffer: buffer, formatDescription: CMVideoFormatDescription(imageBuffer: buffer),
            sampleTiming: CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockGetTime(CMClockGetHostTimeClock()),
                                             decodeTimeStamp: .invalid)
        )
        sample.sampleAttachments[0][.displayImmediately] = true
        return sample
    }
}
#endif

/// Watts, below them heart rate and time in one line; the heart rate zone is a stripe. Muted, so that it doesn't draw the eye
/// from the video: only being off target and notes stand out. Zone colours as in styles.css.
/// Square, because iPadOS limits the shorter side: this shape can be pinched to the smallest window.
private enum OverlayPicture {
    /// Everything is laid out for this size and scaled to the window.
    static let side: CGFloat = 300
    private static let stripe: CGFloat = 14
    private static let background = color(0x171716)
    private static let text = color(0xC4C1B9)
    private static let quiet = color(0x98958D)
    private static let attention = color(0xF2B324)
    private static let zones = [background, color(0x8A8A84), color(0x3D8BFF), color(0x2FBF71), color(0xF2B324), color(0xF04A3E)]

    static func draw(_ glance: Glance, in context: CGContext, size: CGSize) {
        context.scaleBy(x: size.width / side, y: size.height / side)
        background.setFill()
        UIRectFill(CGRect(x: 0, y: 0, width: side, height: side))
        zones[min(max(glance.zone, 0), 5)].setFill()
        UIRectFill(CGRect(x: 0, y: 0, width: stripe, height: side))

        let arrow = glance.off == "low" ? "↓" : glance.off == "high" ? "↑" : ""
        let watts = NSMutableAttributedString(attributedString: string(arrow, font(60, .semibold), attention))
        watts.addAttribute(.baselineOffset, value: 22, range: NSRange(location: 0, length: watts.length))
        watts.append(string(glance.watts.map(String.init) ?? "–", font(136, .semibold), glance.off == nil ? text : attention))
        watts.append(string(" W", font(34, .medium), quiet))
        center(watts, y: 118)

        if let note = glance.note {
            let bad = note.tone == "bad"
            if bad {
                color(0xC8322A).setFill()
                UIRectFill(CGRect(x: stripe, y: 200, width: side - stripe, height: 76))
            }
            center(string(note.text, font(42, .semibold), bad ? .white : attention), y: 238)
        } else {
            let line = NSMutableAttributedString(attributedString: string(
                "\(glance.hr.map(String.init) ?? "–") bpm", font(42, .semibold), quiet.withAlphaComponent(glance.hrStale ? 0.5 : 1)))
            line.append(string(" · \(glance.time)", font(42, .medium), quiet))
            center(line, y: 238)
        }
    }

    /// Centred beside the stripe, scaled down if too wide.
    private static func center(_ text: NSAttributedString, y: CGFloat) {
        guard let context = UIGraphicsGetCurrentContext() else { return }
        let size = text.size()
        let scale = min(1, (side - stripe - 24) / size.width)
        context.saveGState()
        context.translateBy(x: (side + stripe) / 2, y: y)
        context.scaleBy(x: scale, y: scale)
        text.draw(at: CGPoint(x: -size.width / 2, y: -size.height / 2))
        context.restoreGState()
    }

    private static func string(_ text: String, _ font: UIFont, _ color: UIColor) -> NSAttributedString {
        NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
    }

    /// The condensed system font with digits of equal width, so the numbers don't jump.
    private static func font(_ size: CGFloat, _ weight: UIFont.Weight) -> UIFont {
        let descriptor = UIFont.systemFont(ofSize: size, weight: weight, width: .condensed).fontDescriptor.addingAttributes([
            .featureSettings: [[UIFontDescriptor.FeatureKey.type: kNumberSpacingType,
                                UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]]
        ])
        return UIFont(descriptor: descriptor, size: size)
    }

    private static func color(_ hex: Int) -> UIColor {
        UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
}
