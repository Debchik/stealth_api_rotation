# feat: tinyASR speech engine, stealth-by-default privacy, and Gemini proxy / error / rotation fixes

> **TL;DR** — Three independent improvements on top of `main` (`b055c26`):
> 1. a fast on-device **tinyASR** speech engine (English / Russian / Ukrainian),
> 2. **stealth-by-default** privacy mode with mini-overlay launch, and
> 3. a working **Google Gemini** provider behind proxies and free-tier limits
>    (system-proxy fetch, detailed API errors, automatic model rotation).
>
> All three were reviewed by three independent reviewers (security, correctness,
> build/CI) and their findings were addressed in the final commit. Full test
> suite: **1605 tests, 1597 pass, 0 fail**. macOS and Windows x64 builds are
> produced and verified.

---

## Motivation

Artёmio already had good speech engines (GigaAM, Whisper, Parakeet) and a
privacy mode, but:

- the Russian/Ukrainian recognition of the built-in engines is noticeably
  worse than the tinyASR models we use elsewhere, and tinyASR is a tiny,
  dependency-free Rust library that fits Artёmio's local-first design;
- privacy mode was off by default and the app launched into the full
  dashboard, so the first thing a meeting participant sees is the assistant
  window itself;
- the Gemini provider failed behind corporate proxies (undici's global
  `fetch` ignores OS proxy/PAC settings), hid every server error behind a
  generic message, and had no defence against free-tier rate limits.

## What changed

### 1. tinyASR speech engine (macOS + Windows x64)

**New engine:** "tinyASR en-ru-uk" in **Settings → Audio → Speech to text**,
alongside GigaAM / Whisper / Parakeet. One compact INT4 model covers
English, Russian and Ukrainian; spoken-language detection (tinylid) picks
the language per segment, so mixed-language meetings work without switching.

**How it works**

- **Model download.** The model ships as `.gz` archives on GitHub
  (`dkaraush/tinyasr`), not Hugging Face. `src/speech/speech-model.cjs`
  pins each archive by compressed size + SHA-256 and the decompressed
  size + SHA-256, verifies before use, and downloads automatically on first
  selection (`en-ru-uk.tzf` ≈ 38 MB, `silero_vad.onnx`, `tinylid.bin`).
- **Native worker.** Inference runs in a small Rust binary
  (`native/tinyasr/`, pinned upstream rev `8bdecc4d…`) that speaks the same
  JSON-lines protocol as the sherpa-onnx worker (`ready` / `transcript` /
  `error` / `fatal`, word timings for diarization alignment). The upstream
  source is vendored (`cargo vendor`, offline builds) and its GPL-3.0
  license texts are in `licenses/common/` with NOTICE entries.
- **Build integration.** `scripts/compile-tinyasr.cjs` builds for
  `aarch64-apple-darwin` (macOS) and `x86_64-pc-windows-msvc` / GNU
  cross-builds (Windows), signs the worker, and gates the ZIP on its
  presence. `rust-toolchain.toml` (1.88) plus CI jobs in `test.yml` /
  `release.yml` actually compile the worker. Linux is intentionally
  excluded (no worker build there) instead of failing at spawn time.
- **Fallback safety.** If tinylid is missing, the worker falls back to a
  fixed language and says so in a `status` frame instead of silently
  degrading.

### 2. Stealth by default

**What:** new installs start private. Privacy mode (`contentProtection` +
`noFocusWhenPrivate`) is on by default, and the app launches in the
capture-excluded mini overlay instead of the full dashboard.

**How it works**

- `src/main/preferences.cjs` defaults both flags to `true`. A one-time
  migration (`stealthVersion: 1`) applies the same defaults to existing
  profiles; toggles made afterwards are respected, and imported profiles
  keep their own privacy choice (`transfer-format.cjs`).
- `openInitialWindow()` and the `activate` handler open the mini overlay
  under stealth (on macOS/Windows; Linux keeps the saved placement because
  content protection is a no-op there). First-run onboarding and explicit
  pages still open the Dashboard.
- The review window inherits content protection, and the Dock icon /
  Mission Control entry are hidden as before. Privacy can still be toggled
  off from the UI — this changes the default, not the capability.

> Note: `setContentProtection` is best-effort on ScreenCaptureKit-based
> capture tools. It hides the window from most screen-sharing in practice,
> but it is not a guarantee against every capture method.

### 3. Gemini: system-proxy fetch, detailed API errors, model rotation

**System-proxy fetch.** Direct providers now use Electron's `net.fetch`
(Chromium's network stack) instead of Node's global `fetch`, so requests
honour OS proxy and PAC settings — the same proxy a browser would use.
Local HTTP servers (LM Studio, Ollama, custom) deliberately bypass the
proxy so the Bearer key is never sent in cleartext through one.

**Detailed API errors.** `apiError()` now returns translatable `UiError`s:
bad key (including `invalid_api_key` echoes), rate limits, geo-blocks
("User location is not supported" → VPN guidance), context overflow, and
— for everything else — the HTTP status plus the server's own message in
the transient connection banner. Verbatim server text is **not** persisted
into chat history. New strings are translated in all 7 shipped locales.

**Automatic model rotation.** `src/providers/gemini-rotation.cjs` tracks
per-model RPM / TPM / RPD budgets locally (sliding minute windows, UTC-day
counts) using the free-tier limits from AI Studio's Rate Limit page
(checked 2026-12-29) and walks this chain, cheapest/high-quota first:

| Order | Model | RPM | TPM | RPD |
|---|---|---|---|---|
| 1 (default) | `gemini-3.5-flash-lite` | 15 | 250K | 500 |
| 2 | `gemini-3.1-flash-lite` | 15 | 250K | 500 |
| 3 | `gemini-2.5-flash-lite` | 10 | 250K | 20 |
| 4 | `gemini-3.6-flash` | 5 | 250K | 20 |
| 5 | `gemini-helium` | 5 | 250K | 20 |
| 6 | `gemini-3.8-flash` | 5 | 250K | 20 |
| 7 | `gemini-3-flash` | 5 | 250K | 20 |
| 8 | `gemini-4-hydrogen` | 5 | 250K | 20 |

A user-selected chain model is tried first while it has headroom; on a
`429` (before the first streamed delta) the request transparently retries
on the next model, and the exhausted model cools down for a minute.
Models outside the chain are used as-is and never rotated. `models/`
prefixed IDs from `/models` are normalised for matching but the request
uses the server-listed form.

## Commits

```
d927785  Address PR review: vendored tinyASR source, Rust CI provisioning, MSVC targets, Gemini prefix handling
e8e7fe1  Docs: PR description and friend setup guide
c4ce36c  Gemini: system-proxy fetch, detailed API errors, model rotation
461866c  Stealth by default: privacy mode on, launch in mini overlay
5bf32ec  Add tinyASR speech engine (macOS + Windows x64)
```

## Testing

- **Full suite:** `npm test` — **1605 tests, 1597 pass, 0 fail** (8 skipped, platform-specific).
- **Lint/locales:** `npm run lint:js`, `npm run locales:check` — pass.
- **New tests:** `tests/gemini-rotation.test.cjs` (chain, budgets, `models/`
  prefix, 429 retry), `tests/stealth-migration.test.cjs` (defaults,
  one-time migration, import fidelity), plus updated
  `direct-providers`, `mini-layout`, `dashboard`, `release-packaging` tests.
- **macOS build:** `make install` produces a signed `.app`; verified:
  launches in the mini overlay, Codex connects, `record start` spawns
  `tinyasr-worker`, Russian/English WAVs transcribed in ~0.1 s.
- **Windows x64 build:** cross-built on macOS (`npm run build:windows -- x64`);
  the ZIP was inspected — `resources/tinyasr-worker.exe` (PE), rotation
  module, speech model present. **No Windows runtime testing was done**
  (no Windows machine available).
- **Proxy path:** `net.fetch` smoke-tested against a local server
  (`/models`, SSE streaming, `redirect: 'error'`).
- **Reviews:** three independent reviewers (security/privacy, correctness,
  build/CI) reviewed the branch; all blockers and majors were fixed in
  `d927785` and the suite re-run.

## Known limitations

- **Windows arm64:** the worker is not cross-built for `aarch64-pc-windows-*`
  (no MinGW for arm64 on the build host); arm64 Windows builds fall back to
  the other speech engines. macOS is Apple Silicon only (as upstream).
- **Linux:** no tinyASR worker; the engine is not offered there.
- **Gemini geo-restrictions:** Google rejects requests from unsupported
  regions regardless of the app. The proxy fix helps only when the proxy
  actually changes the exit IP — check with https://api.ipify.org.
- **Rotation limits drift:** the RPM/TPM/RPD numbers are a free-tier
  snapshot from 2026-12-29. They live in one constant
  (`GEMINI_ROTATION_CHAIN`) so they can be re-checked in one place.
- **Stealth migration:** the one-time migration turns privacy on even for
  profiles that had it explicitly off. It is reversible (toggle in the UI)
  and happens once; afterwards choices are preserved.

## Reviewer notes

- Each feature is a separate, revertable commit; the three areas touch
  mostly disjoint files.
- No breaking changes to existing settings, history formats, or other
  providers. The stealth migration only sets two preference defaults.
- The tinyASR model archives are pinned by dual (compressed +
  decompressed) SHA-256 — if upstream re-publishes them, the hashes in
  `src/speech/speech-model.cjs` must be updated deliberately.
- A `FRIEND_SETUP.md` (Russian) in this branch documents end-user setup,
  tinyASR and Gemini configuration, and VPN troubleshooting.

---

*PR vs MR:* a Pull Request (GitHub) and a Merge Request (GitLab) are the
same idea on different platforms — a proposal to merge a branch, with
review comments and CI status. This file is the body of a GitHub PR.
