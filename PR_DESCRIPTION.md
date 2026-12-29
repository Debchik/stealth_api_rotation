<!--
PR vs MR — a 30-second explainer for reviewers who may come from a different forge:

A "Pull Request" (PR) and a "Merge Request" (MR) are the same idea on different
platforms. GitHub calls it a Pull Request; GitLab calls it a Merge Request.
Both propose merging a branch into another branch, collect review comments, and
record CI status before the merge. The only difference is the name (and the
hosting platform's UI). This file is written as the body of a GitHub PR.
-->

# feat: tinyASR speech engine, stealth-by-default, and Gemini proxy/rotation

## Summary

This branch (`feat/tinyasr-stealth-gemini-rotation`) contains three commits on
top of upstream `main` (`b055c26`), each a self-contained feature:

1. **Add tinyASR speech engine (macOS + Windows x64)** — `5bf32ec`
2. **Stealth by default: privacy mode on, launch in mini overlay** — `461866c`
3. **Gemini: system-proxy fetch, detailed API errors, model rotation** — `c4ce36c`

Together they add a small, fast, multilingual on-device speech recognizer, make
the app discreet out of the box, and make the Google Gemini (AI Studio)
provider work reliably behind corporate/school proxies and free-tier rate
limits.

## 1. tinyASR speech engine

**What:** a new speech-to-text engine, "tinyASR en-ru-uk", alongside the
existing engines. It recognises English, Russian, and Ukrainian from a single
compact model.

**How it works:**

- The model is distributed as `.gz` archives on GitHub
  (`dkaraush/tinyasr`), not on Hugging Face, so `src/speech/speech-model.cjs`
  pins each archive by expected compressed size, compressed SHA-256, and the
  decompressed size/SHA-256, and verifies the download before use. The model
  downloads automatically the first time the engine is selected.
- Inference runs in a small native Rust worker (`native/tinyasr/src/main.rs`,
  built with Cargo) instead of a Python process. `scripts/compile-tinyasr.cjs`
  builds it for macOS natively and cross-builds it for Windows x64
  (`x86_64-pc-windows-gnu`, via MinGW) as part of the normal build scripts
  (`scripts/build.cjs`, `scripts/build-windows.cjs`). If `cargo` is
  unavailable or the build fails, the build warns and continues — the engine
  is simply unavailable in that build rather than failing the whole build.
- The engine is only offered on `darwin` and `win32`; on Linux the speech
  model list is unchanged (see Limitations).
- It is selectable in **Settings → Audio → Speech to text** and appears in the
  dashboard engine list.

## 2. Stealth by default

**What:** new installs start private. Privacy/content-protection mode is on by
default, and the app launches in the compact mini overlay instead of opening
the full dashboard.

**How it works:**

- `src/main/preferences.cjs` defaults `contentProtection` and
  `noFocusWhenPrivate` to `true`. A one-time migration (`stealthVersion: 1`)
  applies the same defaults to existing profiles that have never opted into
  the new behaviour, so upgrading users also get stealth without losing their
  other settings.
- `src/main/window-manager.cjs` starts a stealth session in the mini overlay
  (never the full window), applies `setContentProtection()` and
  `hiddenInMissionControl`, and skips the taskbar on Windows. The user can
  still toggle privacy off from the UI — this changes the default, not the
  capability.
- `src/main/lifecycle.cjs`, `review-window.cjs`, and `transfer-format.cjs`
  were adjusted so the first-run and review flows respect the mini-overlay
  start instead of forcing a full window.

## 3. Gemini: system-proxy fetch, detailed API errors, model rotation

**What:** three related fixes for the Google Gemini (AI Studio) provider.

### System-proxy fetch

`src/providers/index.cjs` now routes provider HTTP through Electron's
`net.fetch` (Chromium's network stack) instead of Node's global `fetch`. This
means requests honour the OS proxy settings and PAC files — the same proxy a
browser would use — instead of going direct and failing (or being blocked)
behind corporate/VPN setups. The fetcher is injectable, so tests still run
offline.

### Detailed API errors

`src/providers/direct-client.cjs` surfaces the provider's actual error
message/status instead of a generic failure, so geo-blocks, quota errors, and
bad keys are diagnosable from the UI rather than looking like a network
outage. Locale strings for these messages were added in all shipped locales.

### Automatic model rotation

`src/providers/gemini-rotation.cjs` implements a free-tier-aware model chain
(`GEMINI_ROTATION_CHAIN`): cheap, high-quota models first
(`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, …), stronger models as
fallbacks. A per-process rate tracker estimates request/token usage against
each model's RPM/TPM/RPD limits and picks the first model with headroom; a
model that returns a rate-limit error is cooled down and the next model in the
chain is tried. A user-selected model that is in the chain is preferred while
it has headroom; models outside the chain are used as-is and never rotated.
Limits are the free-tier numbers from AI Studio's Rate Limit page as of
2026-12-29, documented in the source.

## Testing

- **Unit tests:** `npm test` — **1604 tests pass.**
- **macOS build:** verified end-to-end (`make setup` / `make install`,
  signed `.app` produced and launched).
- **Windows x64 cross-build:** partially verified. The Windows build
  progressed through the capture helper (`.build/windows/capture-x64/`,
  `.build/windows/dotnet-x64/`) and staged application files, but the final
  packaged zip was **not** produced in this environment — `.build/windows/`
  contains intermediate/staging output only, no `*.zip`. Treat the Windows
  x64 package as *built but not yet packaged*; a clean `npm run
  build:windows` run on a Windows or fully-provisioned cross-build host is
  still needed before release.
- New tests cover the Gemini rotation logic (`tests/gemini-rotation.test.cjs`),
  the stealth migration/defaults (`tests/stealth-migration.test.cjs`), mini
  layout behaviour, and the tinyASR dashboard entry.

## Known limitations

- **Windows arm64:** the tinyASR worker is not cross-built for arm64
  (`aarch64-pc-windows-gnu` support exists in the build script but was not
  produced/verified here); Windows arm64 builds fall back to the other speech
  engines.
- **Linux:** no tinyASR worker. The engine is not offered on Linux; existing
  engines (e.g. Whisper/Parakeet via sherpa-onnx/MLX) are unaffected.
- **Gemini geo-restrictions:** Google AI Studio rejects requests from
  unsupported regions ("User location is not supported"). The system-proxy
  change helps only if the configured proxy actually changes the exit IP —
  a VPN that leaves the public IP unchanged will not fix it.
- **contentProtection is best-effort:** on macOS ScreenCaptureKit it hides
  the window from screen recordings/captures on a best-effort basis; it is
  not a guarantee against all capture methods. Stealth mode also assumes the
  mini overlay is acceptable as the launch state — users who prefer the full
  dashboard can toggle privacy off.

## Reviewer notes

- Each commit is independently reviewable and revertable; the three features
  touch mostly disjoint areas (speech, window/preferences, providers).
- The Gemini rotation limits are free-tier snapshots from 2026-12-29 and will
  drift as Google changes quotas — they live in one constant
  (`GEMINI_ROTATION_CHAIN`) precisely so they can be re-checked in one place.
- The tinyASR model download is pinned by dual (compressed + decompressed)
  SHA-256 checks; if upstream re-publishes the model archives, the hashes in
  `src/speech/speech-model.cjs` must be updated deliberately.
- No breaking changes to existing settings, data formats, or other providers.
  The stealth migration is one-way but only sets two preference defaults;
  user choices made afterwards are respected.
