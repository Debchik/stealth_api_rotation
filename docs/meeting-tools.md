# Meeting tools

## During a conversation

- Turn on automatic replies and select **Reply to**. In interview modes, questions and requests trigger replies by default. Choose **Questions and requests only** to apply that filter to other modes. The detector combines related clauses, filters sound checks and suppresses repeated questions for ten seconds. It distinguishes different subjects even if the last sentence is identical. The panel shows the recognized question and a heuristic confidence score. Increase **Question sensitivity** to accept more indirect requests. You can independently enable short follow-ups in context, ignore organizational phrases and include microphone questions. Russian and English intent rules work offline. When multilingual E5 is available locally, the worker classifies individual sentences and compares recent question vectors. The detector keeps direction, numbers, names and the subject of each clause when checking for repeats. Classification has a bounded wait of 180 ms after transcription.
- For a single, clearly recognized question from computer audio, a text-only automatic reply can start after about 1.75 seconds of silence. If recognition finishes after this deadline, the text reply can start as soon as the final words and question check are ready. Saving audio continues in the background. Spoken replies and less certain turns keep the usual pause of about two seconds or longer. Resuming speech cancels the pending reply and gives the speaker more time to finish. If the other person starts speaking during playback, Artёmio stops reading the answer.
- Click the provider name below a completed answer and expand **Time by stage**. For automatic replies, the time from the end of speech to transcription includes silence detection. The wait after transcription includes any remaining pause. Provider time runs from dispatch until the first words arrive, including transport. For Codex, the breakdown also shows whether the chat was opened, resumed or reused, when instructions changed, and how long it took to start and return the first words. The rest of the answer can arrive while the first words appear, so the stages can overlap.
- In **Brief answers** choose **Auto** to reduce reasoning effort on simple definitions when the selected model supports it. Comparisons and complex tasks retain the selected effort even in rapid conversation. Changing only the reply length or follow-up suggestions keeps an open Codex chat and its reference material in place.
- In **History**, open the response timing summary to compare the median and 95th percentile by model. Automatic replies and manual requests appear separately. Each stage counts only replies with that measurement, so older replies can still contribute to the overall times.
- Use the nine quick actions below the chat. All 19 built-in modes, including Plain, have nine distinct defaults in English and Russian. In the mode editor, customize any of the nine labels and requests. An explicit mode prompt takes priority over a shared custom prompt, followed by the mode default and the shared default. Shortcuts and attachments stay with their slots.
- With **Suggest follow-up questions** enabled, ordinary replies request three follow-up questions in the same model call. Plain mode, externally linked chats and exact-output tasks keep their own format. The app accepts a separate `<followups>` footer, validates its JSON and fills missing questions locally. The original model output is retained in history. A standalone JSON response remains intact even when it contains a `suggestions` field. Click a suggested question or press Control + 1–9 on macOS and Alt + 1–9 on Windows or Linux. These follow-ups leave draft files in the composer.
- On macOS, enable answer speech to hear complete sentences during generation. The speech helper prepares the next sentence during playback. Stop playback to discard queued speech. Code and follow-up buttons are silent. **Speak only the first two sentences** also applies to replay.
- In quick settings, toggle **Always on top**, **Click through answer text** and **Keep answer buttons interactive**. Command + Shift + T on macOS or Control + Shift + T elsewhere toggles click-through while the panel has focus. On Linux, X11 and XWayland track the pointer while clicks pass through. In a Wayland session the app prefers XWayland if available, unless a backend was explicitly selected. Native Wayland cannot track a global pointer. After the pointer enters answer text, clicks continue passing through until interaction is restored. Use the restore shortcut before clicking buttons. Native Wayland requires a recovery shortcut to enable this setting.
- **Lock panel interaction** disables the entire panel until you use **Restore panel interaction** (Control + Alt + Shift + T by default, including from another app). Full lock requires a registered recovery shortcut. Hiding or minimizing the panel also releases the lock.

## Track a meeting

In **Tracker**, enter one topic per line or import a TXT or Markdown file into the editor. Save after reviewing the draft. A plan can contain up to 60 topics of 300 characters each. Start a new stage with a heading.

```text
# Release
Confirm the release date
Agree on the test budget
# Staffing
Assign an owner
```

Mark items manually to update the count and percentage. **Link utterance** lets you select a supporting transcript entry. Change or remove the link separately. Clearing a checkmark preserves its link. **Check now** sends the outstanding topics and transcript to the selected model. A source link opens the supporting utterance. Manual decisions take precedence over model suggestions. Reopening an item manually leaves it under manual control.

**Check automatically** is optional for each active meeting. The first check includes the existing transcript. Subsequent checks include new utterances with up to five preceding lines for context. Checks run after five new utterances or 15 seconds and wait while a reply is in progress. Request previews disable automatic checks. Editing a nonempty plan keeps automatic checking active for the same provider and model. Each topic has a persistent ID. Renaming or moving it preserves completion, source links and automatic check progress. Only new topics need a pass over earlier utterances. The plan, links and completion marks are saved with the chat.

## Run an example

**Tests** asks the selected model for runnable assertions together with the displayed implementation. **Optimize** asks for an equivalent implementation and an explanation of the tradeoffs. Both commands send the displayed version to the selected model when clicked. For a supported language they also authorize local execution in Docker. The reply must include exactly one closed code block in the same language. **Tests** runs the generated block once. **Optimize** alternates between the original and the candidate for three runs each. The panel compares median elapsed times including container startup and compilation only if the runs succeed and their output matches. Matching output on one example cannot establish equivalent behavior. Cancel the run from the result area. An ordinary reply never starts a run.

Choose **Run code** on a completed code block. The focused panel also accepts Command + G on macOS or Control + G elsewhere. **Cancel** stops a run. Output stays in the panel until you use **Explain result** or **Fix code** (add Shift to the shortcut). That action sends the selected code and output to your model. Review the code and output before sharing. Generated fixes require another explicit run.

All platforms, including macOS, require a running local Docker engine with Linux containers and the image for the selected language. Artёmio never pulls images or falls back to a host interpreter. TypeScript transformation and compilation run inside the container.

Each run allows 15 seconds, one CPU, 64 processes and 512 MiB of memory with swap disabled. The runner checks the cgroup memory ceiling before executing. It uses a read-only root filesystem, a 192 MiB temporary directory, an unprivileged user, no host mounts and no network. Input and combined output are each limited to 64 KiB.

| Language | Local Docker image |
| --- | --- |
| Python | `python:3.13-slim` |
| JavaScript and TypeScript | `node:22-bookworm` |
| C and C++ | `gcc:14` |
| C# | `mcr.microsoft.com/dotnet/sdk:8.0` |
| Java | `eclipse-temurin:21-jdk` |
| Go | `golang:1.27.4-trixie` |
| Rust | `rust:1-slim` |
| Swift | `swift:6.2` |
| Ruby | `ruby:3.4-slim` |
| Perl | `perl:5-slim` |
| Bash | `bash:5` |
| PHP | `php:8-cli-alpine` |
| Haskell | `haskell:9-slim` |
| R | `r-base:4.6.2` |

## Reproducing the checks

- `npm test` exercises the application, IPC, preferences, imports, voice queue and local execution. On macOS, `npm run test:native` also synthesizes two short files without playing them.
- With E5 already installed, set `ARTEMIO_TEST_MODEL_CACHE` to the directory containing its revision folder and run `node tests/smoke/question-intent.cjs`. This runs 36 checks on synthetic English and Russian utterances without sending meeting data.
- Set `ARTEMIO_TEST_DOCKER=1` for `npm test` to exercise local Python and Node containers. Prepare all images listed above and run `node tests/smoke/docker-runner.cjs` on a local Docker engine with cgroup v2. It checks all 16 languages, immediate and delayed allocations over a small memory limit, isolation, output truncation, cancellation, timeout and cleanup. To run individual examples, pass language IDs such as `python typescript`.
- On a disposable Linux desktop only, use `ARTEMIO_TEST_DESKTOP=1 electron tests/smoke/linux-pointer.cjs` with XTest and xdotool. It moves the test pointer and clicks the fixture window. For the native backend run nested Weston on a disposable outer X server, set `ARTEMIO_TEST_OUTER_DISPLAY` to that server and pass `--ozone-platform=wayland` to Electron.
- On macOS, run `node_modules/.bin/electron tests/smoke/stream-renderer.cjs` to profile the renderer in a hidden window. It sends 160 batches at 25 ms intervals, totaling 24,434 characters with 53 code blocks. The benchmark reports renderer CPU time and peak sampled resident memory. These figures exclude provider latency, the main process and GPU memory.
