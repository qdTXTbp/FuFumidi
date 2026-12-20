# FuFumidi

<p align="center">
  <img src="docs/assets/logo.png" alt="FuFumidi project logo" width="260" />
</p>

<p align="center"><strong>English</strong> | <a href="README-CN.md">中文</a> | <a href="README-JA.md">日本語</a></p>

[About](#about) | [Features](#features) | [Transcriber](#transcriber) | [Editor](#editor) | [Playback](#playback-and-visualization) | [Analysis](#analysis) | [Score](#score) | [Conversion](#conversion-and-video-export) | [Film Scoring](#film-scoring) | [Offline Runtime](#offline-runtime) | [Architecture](#architecture) | [Layout](#repository-layout) | [Getting Started](#getting-started) | [Building](#building-and-packaging) | [Testing](#testing) | [Plugins](#plugins) | [CI](#continuous-integration) | [Credits](#credits) | [License](#license) | [Star History](#star-history)

---

## About

FuFumidi is a desktop MIDI workstation for musicians and arrangers. Start with a recording, a MIDI file or a scanned score. Edit notes, tune vocals and arrange parts, then export sheet music, audio or a performance video.

**Windows downloads**　[Stable releases](https://github.com/qdTXTbp/FuFumidi/releases/latest) · [CNB mirror](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases) · [Beta channel](https://github.com/qdTXTbp/FuFumidi/releases/tag/beta)

[Third-party online installer for the portable edition](https://github.com/monologue82/FuInstaller)

### FuFumidi 7.6.0

- **Rhythm** sits between Music and Workspace. Try First Light with D, F, J and K, or start with Demo. Play 12 built-in MIDI pieces across 48 stages, import your own, edit branching charts and share local replays. See the [Rhythm guide](docs/RHYTHM.md) in Chinese.
- **Workspace** is home to Tuning and Cover. Their pitch-curve and microphone icons, existing links and Ctrl+6 and Ctrl+7 shortcuts lead to the same tools.
- **Settings → AI setup** lets you configure a local program, a chat-compatible service or a dedicated MIDI API. The assistant is off by default. Checking the configuration stays local. See the [setup guide](docs/AI-ACCESS.md) and [four-note example](scripts/examples/ai-midi-demo.py).

[Download 7.6.0 for Windows x64](https://github.com/qdTXTbp/FuFumidi/releases/tag/v7.6.0) · [Release notes](scripts/release-notes-v7.6.0.md)

### Getting started with 7.6.0

**7.5.4 score and downloads**　Read a single piano track on a grand staff or export one hand as MusicXML. Adjust the dividing key under Display. Settings → Updates now downloads a portable ZIP over your preferred route and checks its SHA-256 before saving. Full Windows builds include pip.

**7.5.3 studio update**　Share selections between piano roll, score and studio. Search by artist, album, genre or tag. A new instrument selection refreshes the MIDI mix on export.

Projects retain up to 16 portable undo steps (2 MiB total) across MIDI, lyrics, arrangement and vocal edits. Loop a selected range for A/B cover comparisons.

**7.5.2 startup fix**　If 7.5.0 or 7.5.1 fails with a missing js-yaml module or 7.0.0 keeps downloading, back up your projects and FuFumidiData, quit the app and run the full 7.6.0 installer. For portable builds, extract to a new folder and copy your data after exiting.

**Fixes in 7.5.1.** You can now save a copy of a cover draft with take history. When a preview and a full render share an output path, A/B comparison drops the overwritten take. This release also fixes backward jumps in DiffSinger progress, pedal conflicts at loop boundaries and incorrect video frames when a sample loops.

**Start with an empty session.** Choose New project on the home screen. Add MIDI, drum, backing or audio tracks and save a .fufumidi project before importing any files. Edit, Lyrics, Analysis and Arrangement share the project. Use Import legacy project to open .fufu files.

**Make a vocal arrangement.** Copy a melody to a new vocal track, choose a voicebank and render it once. Enable Render when idle to refresh changed vocals locally. Select Include project MIDI in mix to export the instrumental with the vocals. Open the sampler in Arrangement to slice a recording, sequence it to the beat and save a new track. Start voice conversion manually with recordings and voices you have permission to use.

**Install or update.** Choose `FuFumidi-Setup-7.6.0.exe` for a new installation or `FuFumidi-7.6.0-win-x64-unpacked.zip` for the portable edition. The Windows installer has no Authenticode signature.

Save your projects and back up drafts and their source audio before opening **Settings → Updates**. Separate differential packages are available for 7.0.0 and 7.5.0 through 7.5.4. The updater checks your version and local files. If neither delta applies, it can verify a full update independently. If an older client offers only manual installation, download the installer from the official release.

**Play your first song.** Import [Morning.mid](docs/Morning.mid), double-click to play and switch between the piano roll and score. Compare the melody with the bass in the same measure. Press `F1` for the interface tour or open the Chinese Music Workshop. Its [21 lessons](docs/FuFumidi-7.6-course.md) and [offline manual](docs/FuFumidi-7.6-manual.html) are in Chinese. Download the HTML file to read it locally. The public build offers written lessons, four-beat previews and exercises without recorded narration.

| Task | How to start |
| --- | --- |
| Keep the songs you like | Autoplay reuses one temporary tab. Double-click to keep it. Use **+** to choose a song and search all tabs by song or group. Right-click to pin, group or close several tabs. Files remain in your library. |
| Compare vocal edits | Select a phrase, preview the reference or voicebank and check phonemes and transitions. Render changed phrases and compare takes with A/B. |
| Change voices by section | Choose a start point and preview up to 15 seconds. Set lead, harmony level and pitch for each section. Save a `.fufucover` draft and relink moved audio. Keep audio and models separately. Check transitions before exporting stems and the mix. |
| Make a performance video | Try Stone Steps (concept by **音跃Animato**), Neo Trail (concept by **Maple-Kaede**), Waterfall or Dashboard. Preview dense passages and tempo changes before export. |
| Generate MIDI or transcribe a batch | In 7.6.0, open [Settings → AI setup](docs/AI-ACCESS.md). For 7.5.x, use the [earlier guide](docs/ai-workflows-710.md). Pause a batch, retry one file or recheck a retained reply in the current session. |
| Change key bindings | Search settings by action or key combination. Record, clear or reset a shortcut and resolve conflicts. System-wide bindings are enabled separately. |

Default shortcuts include `Ctrl+T` to choose a song, `Ctrl+W` to close, `Ctrl+Shift+T` to reopen, and `Ctrl+Tab` or `Ctrl+Shift+Tab` to cycle. `Ctrl+K` opens the command palette.

**Transcription and scores.** If Basic Pitch adds weak octave echoes, try **Reduce false octaves** on a short passage. Leave it off for deliberate octave doubling. Export MusicXML from Convert to share melodic parts, lyrics, tempo changes, key and meter. The full score omits drums and markers.

**GPU support.** Choose CUDA for NVIDIA, ROCm for supported AMD devices or XPU for supported Intel devices. DirectML works with compatible ONNX models such as Basic Pitch. Check the [device guide](docs/gpu-710.md) and [GPU packages](https://github.com/qdTXTbp/FuFumidi/releases/tag/gpu-v2). Model, driver and device support vary. Check the backend reported by the task. Replacing a DirectML package reruns the compute check on the last verified adapter index. GPU packages install runtime components separately from application updates.

**What leaves your computer?** Built-in transcription and editing run locally. Updates, optional downloads, online plugin listings and cloud sync use the network. The assistant is off by default. If you select a remote provider and confirm a job, prompts or selected audio are sent to that provider and charges may apply. A custom adapter controls its own network access.

### What it does

- **Audio to MIDI** using three interchangeable local engines (universal, piano-specialized, voice-separated).
- **MIDI editor** with a full piano-roll, CC automation lanes, drums, macros, a logic editor and a list editor.
- **Playback and visualization** with a Synthesia-style waterfall, spectrum, waveform, real-time chord reading and MIDI hardware output.
- **Analysis** that produces key, chord, density and statistical summaries of a song.
- **Score engraving** through Verovio, with automatic clefs and octaves, MusicXML import, and PDF export.
- **Conversion and video export** that renders MIDI back to audio (WAV / MP3 / FLAC / OGG) or to MP4 with synchronized visualization.
- **Film scoring** support: SMPTE timecode, embedded video track, and two-way clicking between score and piano-roll.

### Highlights

- Built-in models run offline. Optional engines (`YourMT3+`, `MIROS` and `hFT-Transformer`) are available through Resources.
- Vue 3 + TypeScript + Vite renderer, rebuilt from the original monolithic renderer.
- Five primary areas (Home / Music / Workspace / Create / Resources), hash-routed sub-tabs, four interface languages, 12 built-in themes, custom accent and image themes, `Ctrl+K` command palette, guided tour and Music Workshop, and a unified static + motion wallpaper library.
- Plugin sandbox that runs third-party code inside its own worker.
- Integrity check and one-click repair for the bundled runtime.
- Signed hot-patch channel (from 6.5.0): engine-only fixes ship as a small signed package that is verified and applied at startup - no new installer, no version bump. See [docs/HOTPATCH.md](docs/HOTPATCH.md).
- Optional native Rust core (`rust-core/`) accelerates batch, CPU-heavy library operations.

### i18n contribution rule

The UI supports four interface languages: **Simplified Chinese / Traditional Chinese / English / Japanese**.

- Add both [English](frontend/src/core/i18n.js) and [Japanese](frontend/src/core/i18n_ja.js) translations for new interface strings.
- Traditional Chinese is auto-derived from the Simplified source via `frontend/src/core/zhHant.js` (no manual per-string translation needed; add to its `PHRASE` map only when a term needs a Traditional-Chinese wording difference).
- On first launch choose a language or follow the browser preference. You can change it later in Settings.

---

## Features

A short map of the main views. Each view is reachable from the sidebar or via the command palette.

| Area | What it holds |
| --- | --- |
| Home | Continue or start a project, recent items, system status, appearance shortcut. |
| Music | Library/playlists, playback, visualization, score. |
| Rhythm | Free play, ranked challenges, adventure, chart creation, community stages, scores and replays. |
| Workspace | Piano-roll editing, lyrics, analysis, arrangement, tuning and covers. Check mute and solo, then choose **Export arrangement as MIDI** and save under a new filename. |
| Create | Transcription, conversion, score conversion and the optional assistant. |
| Resources | Models, soundfonts, storage, plugins and diagnostics. |
| Appearance (drawer) | Themes, accent colour, wallpapers, font size, density, UI scale, language, reduced motion. |
| Settings | Sound, GPU, features, AI setup, shortcuts, cloud sync, updates and feedback. |

---

## Transcriber

The transcriber supports three modes and multiple sub-models. Every mode runs against the bundled Python runtime; the core models ship with the installer, while the optional engines (`YourMT3+`, `MIROS`, `hFT-Transformer`) are downloaded once from the resource centre and then run fully offline.

| Mode | Sub-models | What it is good for |
| --- | --- | --- |
| Universal | `basic-pitch` (ONNX int8), `MuScriptor` (small / medium / large), `YourMT3+` (YPTF+Single), `MIROS` (2025 AMT Challenge champion) | Broad polyphonic material, mixing instruments. |
| Piano | `piano_pt`, `aria`, `transkun`, `hFT-Transformer` | Piano recordings, including pedal detection. |
| Separate | `demucs` (htdemucs) | Vocal-first or stem-separated transcription. |

Advanced options exposed by the view include onset/frame thresholds, minimum note length, merge gap, pedal detection, drum extraction, denoising, normalization, automatic tempo detection, stem export (WAV) and a transcription queue with pause, cancel and reordering.

The engine layer is spread across a small family of Python modules so a specific transcriber can be swapped without touching the UI:

- `engine/engine.py` - front door and dispatch.
- `engine/engine_basic.py`, `engine/engine_muscriptor.py`, `engine/engine_aria.py`, `engine/engine_pt.py`, `engine/engine_transkun.py` - per-model inference; `engine/engine_msst.py` - MSST source separation.
- `engine/pause_gate.py` - the file-flag pause/resume gate shared by every streaming transcriber (MuScriptor token stream, basic-pitch window generator, the batched piano forward loop).
- `engine/engine_gpu.py` detects devices and selects available inference backends.
- `engine/smart_midi.py` - post-transcription correction and smart cleanup.
- `engine/midi_post.py`, `engine/midi_edit.py` - shared MIDI utilities used by the editor and by plugins.
- `engine/deps.py` - dependency check and auto-repair.
- `engine/diag.py` - diagnostic export for support reports.

Transcription results are validated by `engine/tests/`, which exercises the pipeline end-to-end with the fixture files `data/_test_melody.wav` and `data/_test_out.mid`.

---

## DiffSinger Singing Synthesis (Optional Module)

DiffSinger is a **fully optional** AI singing-synthesis module: disabled by default with zero downloads and zero disk footprint; only after enabling does it fetch the two component groups on demand — the Python inference dependencies (`onnxruntime` / `pyyaml`) and the universal NSF-HiFiGAN vocoder (DiffSinger Community Vocoder release by openvpi). **The official training repository is never cloned**: voicebanks ship with ONNX models, and `engine/engine_diffsinger.py` runs inference directly (phonemization → duration allocation → frame-level pitch curve → acoustic → vocoder → WAV), the same way OpenUTAU loads them.

The tuning workbench lets you **pick a MIDI directly from your existing music library**: it parses all non-drum tracks, imports the chosen melody track as the base note sequence, and renders singing after per-note lyric / pitch / duration / vibrato editing — with playback and WAV export. Voicebanks can be imported locally (zip / .oudep) or downloaded from the curated public registry.

---

## Editor

The editor is the largest single surface of the application.

- Piano roll with pencil, select and eraser tools, snap-to-grid from off up to 1/32, click-to-audition and multi-note dragging.
- Undo and redo on full track snapshots with a 32MB/80-step budget, action labels and a size/time history panel.
- Note-edge stretching for independent start and length edits.
- A velocity curve editor with envelope drawing over a selected range.
- CC automation lanes for CC1 (modulation), CC7 (velocity), CC10 (pan), CC11 (expression) and CC64 (sustain), each drawable with a freehand, line or curve brush.
- Drum editor with a 29-instrument by 8-bar grid and per-track visibility.
- Key Switch visualization and mapping, with C-2 to C0 technique names and Spitfire, VSL and EastWest presets.
- Smart quantize with Funk, Jazz, Rock, Latin and custom groove templates, plus an "extract selected as groove" workflow.
- Logic editor for batch rules (target x condition x operation).
- Macro system with built-in macros (project clean-up, batch transpose, velocity normalization) and user-defined macros that are persisted locally.
- Audio alignment tool: load the original audio, see the waveform at the bottom of the piano roll, snap note onsets within a +/-80 ms window, and audition in sync.
- Smart accompaniment that generates three tracks - bass, arpeggiated chords and pad - from a per-bar chord analysis.
- Timbre tools: GM voice picker, apply-to-all-non-drum, and smart timbre selection by range or by name.
- Batch operations: chord selection, delete short notes under 80 ms, loudness +/-10%, transpose +1 / +8 / -1 / -8 semitones.
- Lyrics injection directly from the editor onto selected notes.
- Fullscreen editing, an inspector panel, a help overlay and a `Ctrl+S` export to a native save dialog.

---

## Playback and Visualization

Visual concepts by **音跃Animato** (Stone Steps) and **Maple-Kaede** (Neo Trail). The Neo Trail renderer uses [JMBox WebUI](https://github.com/haveyouwantto/JMBox-webui) under its [MIT license](frontend/src/core/viz/replica/B/vendor/LICENSE-JMBox-WebUI.txt).

- Web Audio synthesis with js-synthesizer plus FluidSynth and GeneralUser.sf2 for MIDI output through the desktop.
- `navigator.requestMIDIAccess` selection of an external MIDI device; note-on / note-off events are mirrored, and an all-notes-off is sent on stop to prevent stuck notes.
- Tempo control is two-way with BPM. Changing the tempo multiplier updates the BPM field and vice versa.
- Mixer popup for volume, pan, solo and mute across tracks.
- Four visualization styles: Synthesia-style note waterfall, spectrum waterfall, oscilloscope waveform and real-time chord reading.
- Dashboard and waterfall layout toggle, plus fullscreen visualization.

---

## Analysis

The analysis view produces a report on the current song.

- Key detection and chord detection over time.
- Pitch, velocity and duration distributions.
- Timeline density (notes per bar, notes per second).
- Natural-language summary of the material, ready to paste into a brief or a caption.

The analysis engine is split between `frontend/src/core/analysis.js` (report assembly) and `engine/music2midi.py` (feature extraction used by the transcriber).

---

## Score

- Verovio-based engraving with automatic clef, 8va, 8vb and 15ma placement.
- Chord markers, lyrics and section marks.
- Score-to-piano-roll sync: click a note on the score and the playback head and piano-roll cursor move together.
- MusicXML import via `frontend/src/core/musicxml.js`, with support for multiple parts, time signatures, key signatures and ornaments.
- PDF export through `printToPDF`, and paginated SVG-to-PNG preview.
- Split preview of score and piano roll side by side.

---

## Conversion and Video Export

`ViewConvert` renders MIDI back to audio or to video.

Audio export supports WAV, MP3, FLAC and OGG (compressed formats are transcoded from a 24-bit WAV master with the bundled ffmpeg), with a choice of 26 timbres (piano, electric piano, organ, strings, brass, flute, guitar, bass, lead, pad, violin, cello, harp, marimba, music box, vibraphone, choir, trumpet, sax, clarinet, oboe, nylon guitar, steel guitar, synth bass, bell, accordion, banjo) plus an auto-select mode that picks a preset per GM program number. Tempo multiplier, sample rate and gain are tunable, and a range selector lets you render the full song or a specific section.

The audio renderer is written as a bucketed offline synthesis (`renderAudioBuffer`), so a single long track does not need a single massive `OfflineAudioContext`.

Video export uses `canvas.captureStream` plus `MediaRecorder` to record the visualization canvas, then runs the captured stream through the bundled ffmpeg via the `video:transcode` bridge to produce an MP4 with the rendered audio. Available controls:

- Aspect ratio: landscape, portrait, subtitle-safe area.
- Resolution: 720p up to 4K.
- Frame rate: 24, 30, 60 fps.
- Quality preset or a custom bitrate.
- Clip length: 15 s, 30 s, 60 s, full song, or a custom range.
- Background: color or image.
- Watermark with adjustable opacity.
- Lyrics subtitles, progress bar and timecode toggles.

The visualization inside the video is one of the four styles above, so the same rendering code is reused for on-screen playback and for offline capture.

---

## Film Scoring

- SMPTE timecode display alongside the transport.
- Embedded video track with synchronized playback; the video is shown in a dock at the top-right of the editing surface.
- Click-to-locate: click a note on the score or the piano roll and the video head jumps to the corresponding timecode.

---

## Offline Runtime

- The full installer includes Python and core models. Installed models can run locally without a connection.
- The base installer ships only the basic-pitch model and downloads additional models on first use, so it is much smaller.
- `engine/deps.py` performs a dependency check on startup and can auto-repair a broken environment.
- An integrity check runs in the background at startup and surfaces a warning banner plus a one-click repair action in the Settings view.
- A SQLite database (`main/db.js`) persists settings, playlists and plugin state locally.
- Wallpapers, video wallpapers and soundfonts ship inside the installer.

---

## Architecture

FuFumidi is a three-process application.

- **Main process** (`main.js`, `preload.js`, `main/`)
  Electron main process, IPC routing, dialogs, settings, playlist, database, updater, video transcode bridge, wallpaper service and plugin host.
- **Renderer** (`frontend/`)
  Vue 3 application built by Vite to `renderer/dist`. State is held in Pinia stores (`stores/app.ts`, `stores/playlist.ts`, `stores/settings.ts`). Views live under `views/`, reusable components under `components/`, and the audio/MIDI/analysis/scoring core lives under `core/`.
- **Python engine** (`engine/`)
  The transcriber and audio-tooling layer. Invoked through a JSON protocol so the renderer only needs a single `bridge.convert` / `bridge.engine.run` call.

Optional accelerations:

- **Rust core** (`rust-core/`) - a standalone native CLI (`fufumidi-core`) driven over a JSON subprocess protocol. It handles the heavy, CPU-bound batch work in the library: track-health scanning (`batch-stats`), duplicate detection via SHA-256 content hashing (`hash-batch`), and batch quantization / transposition (`quantize-batch` / `transpose-batch`). It degrades gracefully to JS / Python when the binary is not bundled. (`src-tauri/` is a separate Tauri migration shell, not used by the current Electron runtime.) Built via `npm run build:rust` and validated by `npm run test:rust`.
- **GPU runtime** detects accelerators and checks backend availability. CPU execution remains available. See the [device guide](docs/gpu-710.md).
- **Plugins** (`plugins/`, `plugin-host.js`, `plugin-worker.js`) - a sandboxed extension system that runs each plugin in a dedicated worker with a scoped API.

---

## Repository Layout

```
FuFumidi/
  main.js                 Electron main entry
  preload.js              Secure bridge from renderer to main
  main/                   Main-process modules (engine, gpu, db, plugins, ...)
  frontend/               Vue 3 + TypeScript renderer
    src/
      views/              One component per app view
      components/         Reusable UI (PianoRoll, EditorCanvas, PlayerBar, ...)
      core/               MIDI, synth, player, analysis, score, viz, i18n
      stores/             Pinia stores
      bridge/             Electron bridge shims
      assets/             Logo and shared images
  renderer/               Built renderer output and vendor files (soundfonts, js-synthesizer, abcjs, verovio)
  engine/                 Python transcriber, models, ffmpeg wrapper, MIDI utilities
    tests/                Engine test suite with fixture wav/midi
  plugins/                Built-in plugins and the plugin developer guide
  src-tauri/              Tauri migration shell (not used by the current Electron runtime)
  rust-core/              Native batch-processing CLI (fufumidi-core) over a JSON protocol
  build/                  Icon, kachina config, installer artwork
  scripts/                Build and verification scripts
  .github/workflows/      CI pipelines
  docs/                   Design, testing, download, release and hot-patch documentation
  patches/                Signed hot-patch manifest + package served from the repo (when present)
```

---

## Getting Started

### Prerequisites

- Windows 10 / 11, macOS 12+ or a recent Linux desktop.
- Node.js 24 and npm, matching Windows CI.
- Python 3.11 (recommended for the separate mode) or Python 3.13 for a slimmer install. The `engine/deps.py` script can detect and repair what is missing.
- Optional: Rust toolchain (`rustc` / `cargo`) for `npm run build:rust`.
- Optional: CUDA toolkit or WSL + MSVC for GPU builds; MSVC is required for the Rust core.

### Installing

Select a Windows installer from [GitHub](https://github.com/qdTXTbp/FuFumidi/releases/latest) or [CNB](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases). Check that the release version matches before switching mirrors.

The updater checks the installed version and runtime before selecting a differential or full update. Differential updates rely on matching files from the previous installation. If signature or integrity checks fail, discard the package and use the full installer from the release page. Save projects and back up important files before upgrading. Leave update archives to the updater.

On first launch the app runs an integrity check and prompts you to repair if anything is missing.

### Running from source

```bash
npm ci
npm --prefix frontend ci
npm run electron:dev
```

`npm run electron:dev` builds the frontend and starts Electron. Transcription also requires Python and the appropriate models. GPU packages target the Windows x64 Python 3.12 runtime.

---

## Building and Packaging

```bash
# Frontend
npm --prefix frontend ci
npm run build:ui

# Desktop runtime
npm ci

# Full installer (Python + core models)
npm run dist:win

# Base installer (basic-pitch only)
npx --no-install electron-builder --config electron-builder.base.yml

# Source archive (7z -mx9)
npm run pack:source

# Rust core
npm run build:rust
```

Before running any of the installer commands, place the large binaries in the expected locations. The build scripts assume:

- `resources/` - Python runtime, `elevate.exe`, and any platform-specific helpers.
- `models/` - transcription model weights (basic-pitch, piano transcriber, Demucs).

Both `resources/` and `models/` are listed in `.gitignore` because they are large.

`engine/deps.py` can be run directly to check and repair the Python environment:

```bash
python engine/deps.py
```

---

## Testing

```bash
# Rust core
npm run test:rust

# Frontend unit tests (macro, i18n, util)
npm run test:ui

# Plugin sandbox
npm run test:plugin

# Everything
npm run test

# Frontend type check
npm run typecheck

# Engine tests
cd engine && pytest
```

`engine/tests/` covers audio I/O, engine configuration, MIDI post-processing and presets against the bundled fixtures.

---

## Plugins

Open **Resources → Plugin Center → Discover plugins**. Select **View details → Download and inspect**. You can cancel an active transfer in the plugin view or the task center. After switching views, choose **Review installation** in the task center to return to the package details. Closing or reloading the app discards the pending package.

Check the source, author, version, permissions, signature and SHA-256 before installing. Only install plugins from trusted sources. Under **Installed**, use **Enable and open** for a plugin with a panel, or open its details to run declared commands. If a previous version is available, its version number appears in the details.

You can also import a local ZIP under **Installed**. For development, see the [plugin guide](plugins/plugin-dev.html) and [quick reference](plugins/README.md).

---

## Continuous Integration

- `.github/workflows/ci.yml` - the gate that runs on `master` / `main`: `npm ci`, build the frontend,
  run the UI tests and the plugin-sandbox tests, then pack and verify the asar.
  Use `node build.js full --isolated` for a local build under `_artifacts/test-710/pack/`.
  The default output is `dist/`. Pass `--use-built-ui` only after a fresh renderer build.
  Keep the adjacent `.asar.unpacked` directory with the archive for engine and synthesis resources.
- `.github/workflows/build.yml` - manual (`workflow_dispatch`): installs the Python and Node
  dependencies, runs the engine probe and packs the asar on Windows, macOS and Linux.
- `.github/workflows/build-installers.yml` - manual: produces Linux and macOS installers.
- `.github/workflows/test-installers.yml` - manual: downloads a release and smoke-tests
  install / launch / uninstall. It takes a `tag` input and needs that release to actually carry
  Linux or macOS assets.

Windows installers are built on a machine with the `resources/` runtime and models. Hosted CI checks the renderer, plugins, shortcuts, update transactions and ASAR. Release verification also covers the installer, update archives, signed manifests and downloads from both mirrors.

Coding conventions are documented in `.github/CODING_GUIDELINES.md`; repository hygiene findings
and their dispositions in `docs/HYGIENE.md`.


## Documentation

| Topic | Document |
| --- | --- |
| Hot patches (small engine fixes without a release) | [docs/HOTPATCH.md](docs/HOTPATCH.md) |
| Full release checklist (build → assets → publish → verify) | [docs/RELEASE.md](docs/RELEASE.md) |
| Downloads, mirrors and the unified task layer | [docs/DOWNLOADS.md](docs/DOWNLOADS.md) |
| Update signing (Ed25519 manifest) | [docs/UPDATE-SIGNING.md](docs/UPDATE-SIGNING.md) |
| Testing (unit, VM matrix, acceptance) | [docs/TESTING.md](docs/TESTING.md) |
| Known issues and their root causes | [docs/known-issues.md](docs/known-issues.md) |
| Vendored binaries and licences | [docs/VENDOR.md](docs/VENDOR.md), [docs/licenses.md](docs/licenses.md) |


## Acknowledgements

FuFumidi is built on a lot of other people's work. Below is what ships in, or is downloaded by, this
application, grouped by what it does. Licences are those of the upstream projects — the authoritative
texts for the bundled components are next to the files they cover and are listed in
[LICENSE](LICENSE); versions and SHA-256 hashes of the vendored binaries live in
[docs/VENDOR.md](docs/VENDOR.md).

### Application shell and interface

- [Electron](https://github.com/electron/electron) + Chromium — the desktop shell
- [Vue 3](https://github.com/vuejs/core), [Vite](https://github.com/vitejs/vite),
  [Pinia](https://github.com/vuejs/pinia), [Vue Router](https://github.com/vuejs/router) — the renderer
- [pdf.js](https://github.com/mozilla/pdf.js) — PDF rendering for the score importer

### Sound and soundfonts

- [js-synthesizer](https://github.com/surikov/js-synthesizer) and
  [FluidSynth](https://github.com/FluidSynth/fluidsynth) (`libfluidsynth`) — SoundFont playback
- [GeneralUser GS](https://schristiancollins.com/generaluser.php) by S. Christian Collins — the bundled default soundfont (CC BY 3.0)
- [FluidR3_GM](https://member.keymusician.com/Member/FluidR3_GM/index.html) (MIT),
  [Salamander Grand Piano](https://sfzinstruments.github.io/pianos/salamander) by Alexander Holm (CC BY 3.0),
  [Arachno SoundFont](https://www.arachnosoft.com/main/soundfont.php),
  [Aspirin-DX Soundbank](https://github.com/NeoSoundFonts/Aspirin-DX-Soundbank) (NeoSoundFonts),
  SGM-V2.01, Timbres of Heaven, FM/GM and GIGA FM — the additional soundfonts in the workshop

### Scores and optical recognition

- [Verovio](https://github.com/rism-digital/verovio) — MusicXML engraving (staff / tablature views)
- [Audiveris](https://github.com/Audiveris/audiveris) — the optional OMR backend, downloaded on demand

### Transcription, separation and analysis models

- [basic-pitch](https://github.com/spotify/basic-pitch) (Spotify) — general audio-to-MIDI, bundled ONNX model
- [piano-transcription-inference](https://github.com/qiuqiangkong/piano_transcription_inference) / the CRNN model
  published on [Zenodo](https://zenodo.org/record/4034264) — the piano-specific transcriber
- [MuScriptor](https://github.com/muscriptor/muscriptor) — the MuScriptor model family
- [Aria-AMT](https://github.com/EleutherAI/aria-amt) (EleutherAI) and `aria-utils` — the Aria chain
- [Transkun](https://github.com/Yujia-Yan/TransKun) — the transkun transcriber
- [Demucs](https://github.com/facebookresearch/demucs) (Meta) — vocal / accompaniment separation
- [MSST](https://github.com/ZFTurbo/Music-Source-Separation-Training) via [pymss](https://pypi.org/project/pymss/) —
  the extra separation models (BS-RoFormer, Mel-Band-RoFormer, HTDemucs, MDX23C, SCNet, Bandit, Swin-UperNet configs)
- [Beat This!](https://github.com/CPJKU/beat_this) — beat grid detection

### Singing synthesis

- [OpenUtau](https://github.com/stakira/OpenUtau) (MIT) — the UTAU-compatible engine this project ports,
  together with the WORLD / `worldline` native runtimes it ships
- [DiffSinger](https://github.com/openvpi/DiffSinger) ecosystem (openvpi) and the
  [NSF-HiFiGAN vocoder](https://github.com/openvpi/vocoders) — AI singing synthesis
- [pypinyin](https://github.com/mozillazg/python-pinyin) — Chinese lyrics to phonemes
- Community voicebank and model releases linked from the in-app catalogue (for example
  [Ria](https://github.com/RibosomeK/RiaDiffSinger), [utsu](https://github.com/titinko/utsu),
  [HowHow-UTAU](https://github.com/EarlySpringCommitee/HowHow-UTAU)) — downloaded by the user, not bundled

### Python runtime and scientific stack

- CPython, and [NumPy](https://github.com/numpy/numpy), [SciPy](https://github.com/scipy/scipy),
  [librosa](https://github.com/librosa/librosa), [soundfile](https://github.com/bastibe/python-soundfile),
  [pretty_midi](https://github.com/craffel/pretty-midi), [mido](https://github.com/mido/mido),
  [PyYAML](https://github.com/yaml/pyyaml), [Pillow](https://github.com/python-pillow/Pillow),
  [tqdm](https://github.com/tqdm/tqdm), [einops](https://github.com/arogozhnikov/einops),
  [OmegaConf](https://github.com/omry/omegaconf), [ml_collections](https://github.com/google/ml_collections),
  [beartype](https://github.com/beartype/beartype), [pydub](https://github.com/jiaaro/pydub),
  [mir_eval](https://github.com/craffel/mir_eval), [resampy](https://github.com/bmcfee/resampy)
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) and [ONNX](https://github.com/onnx/onnx) — model inference
- [PyTorch](https://github.com/pytorch/pytorch) + torchaudio — used by the GPU acceleration packs
- [FFmpeg](https://ffmpeg.org/) (via [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg)) — audio / video encoding

### Storage, packaging and hosting

- [SQLite](https://sqlite.org/) via [sql.js](https://github.com/sql-js/sql.js) — the local library database;
  [adm-zip](https://github.com/cthackers/adm-zip) — archive handling
- [electron-builder](https://github.com/electron-userland/electron-builder) and [NSIS](https://nsis.sourceforge.io/) — installers
- [GitHub Actions](https://github.com/features/actions) — CI
- [Cloudflare Workers](https://workers.cloudflare.com/), D1, R2 and Turnstile — the optional cloud sync service
  (`cloud-sync/`, which you deploy yourself)

If you believe something used here is missing from this list or attributed incorrectly, please open an issue —
we would rather fix the credit than keep an incomplete list.

## Credits

Thanks to OrbisAI Security for providing automated security auditing.


## License

MIT

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=qdTXTbp/FuFumidi&type=Date)](https://star-history.com/#qdTXTbp/FuFumidi&Date)

The repository chart uses [star-history.com](https://star-history.com/).
