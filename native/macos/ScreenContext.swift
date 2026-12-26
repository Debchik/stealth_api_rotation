import CoreImage
import ScreenCaptureKit

enum ScreenSelection: Equatable {
    case displays(Set<CGDirectDisplayID>)
    case region(CGDirectDisplayID, CGSize, CGRect)
    case window(CGWindowID)

    init?(_ value: String) {
        let fields = value.split(separator: ":", omittingEmptySubsequences: false)
        switch fields.first {
        case "window":
            // Electron uses window:<CGWindowID>:<current process flag>.
            guard fields.count == 3, let id = CGWindowID(fields[1]), id != 0, fields[2] == "0" else { return nil }
            self = .window(id)
        case "region":
            let numbers = fields.dropFirst().compactMap { UInt32($0) }
            guard fields.count == 8, numbers.count == 7 else { return nil }
            let size = CGSize(width: Int(numbers[1]), height: Int(numbers[2]))
            let rect = CGRect(x: Int(numbers[3]), y: Int(numbers[4]), width: Int(numbers[5]), height: Int(numbers[6]))
            guard !rect.isEmpty, CGRect(origin: .zero, size: size).contains(rect) else { return nil }
            self = .region(numbers[0], size, rect)
        default:
            let ids = value.split(separator: ",", omittingEmptySubsequences: false)
            let parsed = ids.compactMap { CGDirectDisplayID($0) }
            guard !parsed.isEmpty, parsed.count == ids.count else { return nil }
            self = .displays(Set(parsed))
        }
    }
}

// One stream per explicitly selected source. The call's pointer is encoded
// in the video itself. Do not overlay the local pointer or Artёmio windows.
final class ScreenContext: NSObject, SCStreamOutput, SCStreamDelegate {
    private let id: String
    private let windowID: CGWindowID?
    private let queue = DispatchQueue(label: "local.artemio.screen")
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var stream: SCStream?
    private var timer: DispatchSourceTimer?
    private var hasFrame = false
    private var sentAt = 0.0

    init(_ id: String, windowID: CGWindowID?) {
        self.id = id
        self.windowID = windowID
    }

    static func start(ids: String, owner: pid_t) async throws -> [ScreenContext] {
        guard let selection = ScreenSelection(ids) else { return [] }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let excluded = content.applications.filter { $0.processID == owner }
        var outputs = [ScreenContext]()
        func add(_ id: String, _ filter: SCContentFilter, size: CGSize, rect: CGRect? = nil, windowID: CGWindowID? = nil) async {
            guard size.width > 0, size.height > 0 else { return }
            let output = ScreenContext(id, windowID: windowID)
            let config = SCStreamConfiguration()
            let scale = min(2, 1920 / max(size.width, size.height))
            config.width = max(1, Int(size.width * scale))
            config.height = max(1, Int(size.height * scale))
            if let rect { config.sourceRect = rect }
            if windowID != nil {
                config.scalesToFit = true
                if #available(macOS 14, *) { config.ignoreShadowsSingleWindow = true }
            }
            config.showsCursor = false
            config.minimumFrameInterval = CMTime(value: 1, timescale: 4)
            config.queueDepth = 3
            let stream = SCStream(filter: filter, configuration: config, delegate: output)
            do {
                try stream.addStreamOutput(output, type: .screen, sampleHandlerQueue: output.queue)
                try await stream.startCapture()
                output.stream = stream
                output.startHeartbeat()
                outputs.append(output)
            } catch {
                emit(["display": output.id, "unavailable": true])
            }
        }
        switch selection {
        case let .window(id):
            guard let window = content.windows.first(where: { $0.windowID == id }),
                  window.owningApplication?.processID != owner else {
                emit(["display": ids, "unavailable": true, "windowClosed": true])
                return []
            }
            await add(ids, SCContentFilter(desktopIndependentWindow: window), size: window.frame.size, windowID: id)
        case let .region(id, size, rect):
            guard let display = content.displays.first(where: { $0.displayID == id }),
                  display.frame.size == size else { return [] }
            let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
            await add(String(id), filter, size: rect.size, rect: rect)
        case let .displays(selected):
            for display in content.displays where selected.contains(display.displayID) {
                let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
                await add(String(display.displayID), filter, size: display.frame.size)
            }
        }
        return outputs
    }

    func stop() async {
        timer?.cancel()
        try? await stream?.stopCapture()
        stream = nil
    }

    // ScreenCaptureKit may stop delivering samples on a static desktop.
    // Confirm continuity without repeatedly encoding or copying the same JPEG.
    private func startHeartbeat() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(350), repeating: .milliseconds(350))
        timer.setEventHandler { [weak self] in
            guard let self, hasFrame else { return }
            let now = Date().timeIntervalSince1970
            if now - sentAt >= 0.3 { emit(["display": id, "at": now, "unchanged": true]) }
        }
        self.timer = timer
        timer.resume()
    }

    private func unavailable() {
        hasFrame = false
        emit(["display": id, "unavailable": true])
    }

    private func stopped() {
        unavailable()
        guard let windowID else { return }
        Task {
            guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false),
                  !content.windows.contains(where: { $0.windowID == windowID }) else { return }
            emit(["display": id, "unavailable": true, "windowClosed": true])
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async { self.stopped() }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]], let code = info.first?[.status] as? Int,
              let status = SCFrameStatus(rawValue: code), status != .idle else { return }
        if status == .stopped { stopped(); return }
        guard status == .complete, let buffer = sample.imageBuffer else { unavailable(); return }
        let now = Date().timeIntervalSince1970
        let lag = CMClockGetTime(CMClockGetHostTimeClock()).seconds - sample.presentationTimeStamp.seconds
        let at = lag.isFinite && lag >= 0 ? now - lag : now
        let image = CIImage(cvPixelBuffer: buffer)
        guard let data = context.jpegRepresentation(of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
            options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.84]) else {
            unavailable()
            return
        }
        hasFrame = true
        sentAt = now
        emit(["display": id, "at": at, "jpeg": data.base64EncodedString()])
    }
}
