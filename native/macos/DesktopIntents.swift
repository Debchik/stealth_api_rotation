import AppIntents
import Foundation

// Stay within this process. No URL scheme, external input or chat content is needed.
private enum DashboardPage: String {
    case history, modes, settings
    case newChat = "new-chat", startRecording = "start-recording", chooseMode = "choose-mode"

    @MainActor func open() {
        NotificationCenter.default.post(name: .init("local.artemio.open-dashboard"), object: nil,
                                        userInfo: ["page": rawValue])
    }
}

struct OpenHistoryIntent: AppIntent {
    static let title: LocalizedStringResource = "Open History"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("Open History") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.history.open()
        return .result()
    }
}

struct OpenModesIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Modes"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("Open Modes") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.modes.open()
        return .result()
    }
}

struct OpenSettingsIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Settings"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("Open Settings") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.settings.open()
        return .result()
    }
}

struct NewChatIntent: AppIntent {
    static let title: LocalizedStringResource = "New chat"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("New chat") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.newChat.open()
        return .result()
    }
}

struct StartRecordingIntent: AppIntent {
    static let title: LocalizedStringResource = "Start recording"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("Start recording") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.startRecording.open()
        return .result()
    }
}

struct ChooseModeIntent: AppIntent {
    static let title: LocalizedStringResource = "Choose mode"
    static let openAppWhenRun = true
    static var parameterSummary: some ParameterSummary { Summary("Choose mode") }

    @MainActor func perform() async throws -> some IntentResult {
        DashboardPage.chooseMode.open()
        return .result()
    }
}
