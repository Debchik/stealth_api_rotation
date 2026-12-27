import AppIntents
import Foundation

@main struct DesktopIntentTests {
    @MainActor static var pages = [String]()

    @MainActor static func main() async throws {
        let center = NotificationCenter.default
        let token = center.addObserver(forName: .init("local.artemio.open-dashboard"), object: nil, queue: nil) { event in
            let info = event.userInfo as? [String: String]
            precondition(info?.count == 1)
            let page = info?["page"] ?? ""
            MainActor.assumeIsolated { pages.append(page) }
        }
        defer { center.removeObserver(token) }
        _ = try await OpenHistoryIntent().perform()
        _ = try await OpenModesIntent().perform()
        _ = try await OpenSettingsIntent().perform()
        _ = try await NewChatIntent().perform()
        _ = try await StartRecordingIntent().perform()
        _ = try await ChooseModeIntent().perform()
        precondition(pages == ["history", "modes", "settings", "new-chat", "start-recording", "choose-mode"])
        precondition(OpenHistoryIntent.isDiscoverable && OpenModesIntent.isDiscoverable && OpenSettingsIntent.isDiscoverable)
        precondition(NewChatIntent.isDiscoverable && StartRecordingIntent.isDiscoverable && ChooseModeIntent.isDiscoverable)
        print("PASS: App Intents send only fixed commands")
    }
}
