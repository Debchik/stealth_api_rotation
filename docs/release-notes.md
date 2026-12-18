**Artёmio {{version}}** is an open-source AI assistant for meetings and interviews. Get real-time answers based on live transcripts, screenshots, and project files. Use Codex, Claude Code, or a local model.

**Meetings.** Ask “What did we agree to ship, and who’s taking the next step?” without leaving the call.

**Coding interviews.** With a model that supports images, attach a photo or screenshot of a routing problem. Ask “Find the fastest route in Python. Why can’t we stop as soon as we discover a route to the destination?”

**System design.** Share the requirements for a ride-hailing service like Uber. Ask “How would you track a million trips a day? What happens if two drivers accept the same ride?”

### Key features

- Run a local model with Ollama or LM Studio.
- Add documents and project files to give your assistant context.
- Export selected chats or transfer your settings, history and attachments in a JSON file.

### Downloads

| Platform | Download |
| --- | --- |
| macOS 15+ · Apple silicon | [App ZIP]({{download}}/artemio-{{version}}-darwin-arm64.zip) |
| Windows 10/11 · x64 | [Installer]({{download}}/artemio-{{version}}-windows-x64-setup.exe) · [Portable ZIP]({{download}}/artemio-{{version}}-windows-x64.zip) |
| Windows 10/11 · ARM64 | [Portable ZIP]({{download}}/artemio-{{version}}-windows-arm64.zip) |
| Debian, Ubuntu and Mint | [x64 DEB]({{download}}/artemio_{{version}}_amd64.deb) · [ARM64 DEB]({{download}}/artemio_{{version}}_arm64.deb) |
| Other Linux distributions with glibc | [x64 tar.gz]({{download}}/artemio-{{version}}-linux-x64.tar.gz) · [ARM64 tar.gz]({{download}}/artemio-{{version}}-linux-arm64.tar.gz) |

[Source ZIP]({{download}}/artemio-{{version}}-source.zip) · [SHA-256 checksums]({{download}}/SHA256SUMS)

### Before installing

**macOS.** The app is self-signed and Apple hasn’t notarized it. If macOS can’t verify the app on first launch and you trust this download, go to **System Settings → Privacy & Security** and click **Open Anyway** next to Artёmio. Don’t open the app if macOS reports damage or malware. [First launch on macOS](https://avslyv.github.io/getartemio/guide/#first-launch-on-macos) · [Первый запуск на macOS](https://avslyv.github.io/getartemio/ru/guide/#first-launch-on-macos)

**Windows.** The builds are unsigned. Windows may warn you or block the app on first launch.

Automatic updates are disabled.

[Website](https://avslyv.github.io/getartemio/) · [User guide](https://avslyv.github.io/getartemio/guide/) · [Руководство на русском](https://avslyv.github.io/getartemio/ru/guide/) · [Report a bug]({{repository}}/issues/new) · [AGPL-3.0-only]({{repository}}/blob/v{{version}}/LICENSE)
