import AVFoundation
import Foundation

// Exercise actual offline speech synthesis, without sending sound to an output.
@main struct SynthesisCheck {
    @MainActor static func main() async throws {
        let first = SpeechFile(.init(id: "one", text: "First sentence.", device: "", language: "English", prepareAfter: nil))
        let file = try await AVAudioFile(forReading: first.ready.value)
        precondition(file.length > 0)
        let successor = SpeechFile(.init(id: "two", text: "Next sentence.", device: "", language: "English", prepareAfter: "one"))
        let second = try await AVAudioFile(forReading: successor.ready.value)
        precondition(second.length > 0 && file.length > 0)
        print("PASS: prepared speech files contain \(file.length) and \(second.length) frames")
        let discarded = SpeechFile(.init(id: "discard", text: "Cancelled.", device: "", language: "English", prepareAfter: "two"))
        discarded.cancel()
        do { _ = try await discarded.ready.value; fatalError("Pending synthesis was played") }
        catch is CancellationError { print("PASS: cancelled before synthesis") }
    }
}
