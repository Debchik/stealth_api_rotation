import Foundation
import FluidAudio

struct Request: Decodable {
    let action: String
    let pcm: Data
}

struct Turn: Encodable {
    let speaker: String
    let start: Float
    let end: Float
}

struct Response: Encodable {
    var ready: Bool?
    var segments: [Turn]?
    var vector: [Float]?
    var error: Bool?
}

func emit(_ response: Response) throws {
    var data = try JSONEncoder().encode(response)
    data.append(10)
    try FileHandle.standardOutput.write(contentsOf: data)
}

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let models = try DiarizerModels.load(
    localSegmentationModel: directory.appendingPathComponent("pyannote_segmentation.mlmodelc"),
    localEmbeddingModel: directory.appendingPathComponent("wespeaker_v2.mlmodelc"))
try emit(Response(ready: true))
while let line = readLine() {
    do {
        let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
        guard request.pcm.count.isMultiple(of: 4), (4...1_200_000).contains(request.pcm.count) else {
            try emit(Response(error: true))
            continue
        }
        let audio = request.pcm.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
        // Only Artёmio's clean-speech tracker carries identities across clips.
        let manager = DiarizerManager(config: DiarizerConfig(clusteringThreshold: 0.5, minSpeechDuration: 0.3, minSilenceGap: 0.1))
        manager.initialize(models: models)
        if request.action == "segment" {
            let result = try manager.performCompleteDiarization(audio)
            try emit(Response(segments: result.segments.map {
                Turn(speaker: $0.speakerId, start: $0.startTimeSeconds, end: $0.endTimeSeconds)
            }))
        } else {
            try emit(Response(vector: manager.extractSpeakerEmbedding(from: audio)))
        }
    } catch {
        try emit(Response(error: true))
    }
}
