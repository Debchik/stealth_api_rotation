<!-- artemio:changes -->
### What's new


<!-- /artemio:changes -->

---

**Artёmio {{version}}** is an open-source AI assistant for meetings and interviews. Get real-time answers based on live transcripts, screenshots, and project files. Use Codex, Claude Code, or a local model.

**Meetings.** Ask “What did we agree to ship, and who’s taking the next step?” without leaving the call.

**Coding interviews.** With a model that supports images, attach a photo or screenshot of a routing problem. Ask “Find the fastest route in Python. Why can’t we stop as soon as we discover a route to the destination?”

**System design.** Share the requirements for a ride-hailing service like Uber. Ask “How would you track a million trips a day? What happens if two drivers accept the same ride?”

### Key features

- Real-time transcription with GigaAM, Whisper and Parakeet.
- AI-powered answers based on conversations, screenshots and documents.
- Step-by-step solutions to coding problems from photos or screenshots, with code and complexity analysis.
- Support for Codex, Claude Code, Antigravity, Gemini, OpenAI and more.
- Resume existing AI conversations and switch models within the same chat.
- Fully offline mode with Ollama and LM Studio.
- 19 built-in modes for interviews, meetings, lectures and more.
- Interactive architecture diagrams and code generation.
- Personal knowledge base with semantic search.
- Automatic meeting notes and searchable conversation history.
- Customizable floating overlay with Privacy Mode.
- Two-way voice conversations with GPT Live.
- Chat export and import.

### Downloads

| Platform | Download |
| --- | --- |
| macOS 15+ · Apple silicon | [DMG with CLI]({{download}}/artemio-{{version}}-darwin-arm64.dmg) · [App ZIP]({{download}}/artemio-{{version}}-darwin-arm64.zip) |
| Windows 10/11 · x64 | [Installer]({{download}}/artemio-{{version}}-windows-x64-setup.exe) · [Portable ZIP]({{download}}/artemio-{{version}}-windows-x64.zip) |
| Windows 10/11 · ARM64 | [Portable ZIP]({{download}}/artemio-{{version}}-windows-arm64.zip) |
| Debian, Ubuntu and Mint | [x64 DEB]({{download}}/artemio_{{version}}_amd64.deb) · [ARM64 DEB]({{download}}/artemio_{{version}}_arm64.deb) |
| Other Linux distributions with glibc | [x64 tar.gz]({{download}}/artemio-{{version}}-linux-x64.tar.gz) · [ARM64 tar.gz]({{download}}/artemio-{{version}}-linux-arm64.tar.gz) |

[Source ZIP]({{download}}/artemio-{{version}}-source.zip) · [SHA-256 checksums]({{download}}/SHA256SUMS)

### Before installing

On macOS, run `Artёmio.pkg` from the DMG to install the app and make `artemio-cli` available in Terminal. The installer requires administrator access. The ZIP is available for manual installation.

The macOS app is self-signed and has not been notarized by Apple. The Windows builds are unsigned. Your system may warn you or block the app on first launch. Artёmio checks GitHub Releases automatically and asks before downloading an update.

[Website](https://avslyv.github.io/getartemio/) · [User guide](https://avslyv.github.io/getartemio/guide/) · [Руководство на русском](https://avslyv.github.io/getartemio/ru/guide/) · [Report a bug]({{repository}}/issues/new) · [AGPL-3.0-only]({{repository}}/blob/v{{version}}/LICENSE)

{{changelog}}

<a href="https://avslyv.github.io/getartemio/">
  <img width="100%" alt="Artёmio — AI assistant for meetings and interviews" src="https://raw.githubusercontent.com/avslyv/artemio/v{{version}}/docs/media/banner-en.png">
</a>
