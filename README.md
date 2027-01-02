# FuFumidi

<p align="center">
  <img src="docs/assets/logo.png" alt="FuFumidi project logo" width="260" />
</p>

<p align="center"><strong>English</strong> | <a href="README-CN.md">中文</a> | <a href="README-JA.md">日本語</a></p>

**[7.9.4 release notes (Chinese)](scripts/release-notes-v7.9.4.md)** · ACE Music V1 Flash 0.4.4 now downloads from the CNB mirror first, with rhythm-stage pre-render and long-score notation fixes. This release also verifies the Kachina in-app updater. Back up projects and media before updating; audio stays local.

**[7.8.5 release notes (Chinese)](scripts/release-notes-v7.8.5.md)** · Audio stays local. Back up existing projects before updating. The new `.fufu` format cannot open older projects.

[About](#about) | [Features](#features) | [Transcriber](#transcriber) | [Voices](#singing-voice-conversion-and-dialogue) | [Editor](#editor) | [Playback](#playback-and-visualization) | [Analysis](#analysis) | [Score](#score) | [Conversion](#conversion-and-video-export) | [Film Scoring](#film-scoring) | [Offline Runtime](#offline-runtime) | [Architecture](#architecture) | [Layout](#repository-layout) | [Getting Started](#getting-started) | [Building](#building-and-packaging) | [Testing](#testing) | [Plugins](#plugins) | [CI](#continuous-integration) | [Credits](#credits) | [License](#license) | [Star History](#star-history)

---

## About

FuFumidi is a desktop MIDI workstation for musicians and arrangers. Start with a recording, a MIDI file or a scanned score. Edit notes, tune vocals and arrange parts, then export sheet music, audio or a performance video.

**Windows downloads**　[Stable releases](https://github.com/qdTXTbp/FuFumidi/releases/latest) · [CNB mirror](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases)

[Third-party online installer for the portable edition](https://github.com/monologue82/FuInstaller)

### FuFumidi 7.8.3

Development preview. See GitHub Releases for the latest published build.

- **Two libraries.** Browse MIDI and local audio independently without interrupting playback. In MIDI Link, check the offset and add anchors to sync a recording with visualizations, notation or a six-key chart.
- **Performance and video.** Click or drag across the waterfall keyboard. Select enhanced stone, cloud or light-trail scenes. Choose the scrolling score template in Create → Render for notation videos.
- **DiffSinger.** Under Singer and Training, inspect authorized solo singing takes and their labels, train or fine-tune locally and compare voicebanks.
- **Help and exit.** Press `F1` to search the guide or resume a chapter. Closing the main window asks each time by default. You can remember a choice to quit or minimize to the tray.

### FuFumidi 7.8.2

- **Preview edits**　Select notes in the piano roll and open the Dot assistant. Try transposing the selection up two semitones. Review the affected notes and tracks before applying the change. Press `Ctrl+Z` to undo.
- **Local MCP access**　Off by default. Start with read-only access under **Settings → AI connections → MCP clients**. Granting full control makes 23 tools available for editing, playback, saving and task management without approval for each action. You still handle file pickers and license prompts. See the [connection guide](docs/AI-ACCESS.md) (Chinese).
- **Singing and covers**　Download 11 new original DiffSinger singers and 1,265 community RVC voice and index pairs for HoYoverse titles on demand. Language variants count separately. Fixed a conflict with computer vision dependencies that could prevent HuBERT from loading.
- **Downloads and storage**　Improved source selection and resuming interrupted downloads, including updates. Installation releases temporary packages. Periodic cleanup runs while idle and removes expired temporary files, caches and logs. Projects, drafts and exports are preserved.

### FuFumidi 7.8.1

- **Tuning workspace**　Tuning opens with a large piano roll, even outside Work mode. Open tools and note properties as needed. This release fixes the properties panel for selected notes, scrolling and redraws.
- **Transcription and scores**　Choose Universal, Piano or Audio processing. Compare a passage with the original recording and recheck drum hits. Choose PDF pages or import an image, then review recognized staves one line at a time.
- **Editing and arrangement**　Workspace → Edit opens a large piano roll with a lyrics lane. Use **Project** to show project controls and the save icon to save. Choose **Arrange** in the same toolbar to move clips across tracks on the Timeline or inspect them in Proof. Double-click an editable MIDI clip to return to its notes in the piano roll.
- **Vocals and dialogue**　Tuning now uses DiffSinger exclusively. Use RVC in Cover to change a recorded voice, or use a local GPT-SoVITS model in Dialogue for spoken lines. See the [singer catalog](docs/diffsinger-resources-7.8.md) and [voice sources](docs/voice-sources-7.8.md) for availability and terms (Chinese).
- **Rhythm**　Press `Ctrl+9` to [play](docs/RHYTHM.md) one of 150 built-in MIDI tracks or open your playlist. Six-lane (`A S D J K L`) charts prioritize melody onsets. The record and highlight follow your selection. Hit feedback and results follow the workstation theme. Enable **Reduce motion** to limit animation.

### Install or update

For Windows x64, choose `FuFumidi-Setup-7.9.4.exe` or extract the complete portable archive `FuFumidi-7.9.4-win-x64-unpacked.zip` into a new folder. Check the version on the release page and use its `SHA256SUMS.txt` to verify the download.

Back up projects, drafts, voicebanks and source recordings before opening **Settings → Updates**. Let the app verify and apply update ZIPs. If in-app updates are unavailable, use the full installer. Avoid extracting update ZIPs over your existing installation.

### Quick guide

**Start with an empty session.** Choose New project on the home screen. Add MIDI, drum, backing or audio tracks and save a new `.fufu` project before importing files. Use the earlier version to export material from older projects. All five Workspace tabs support **Work mode**. It hides the sidebar and bottom player and keeps play, stop and seek controls at the top. Exit with the same button or press `Esc` outside text fields and dialogs.

**Set lyrics to a melody.** Open the lyrics lane in Workspace → Edit. Drag its edge to resize it or adjust timing in full screen. Check timed lines or select notes, choose a melody and click **Send to Vocal Editor**. This adds an editable track in Tuning. You can undo it without changing the original lyrics or other tracks. Choose a singer before previewing. Select Include project MIDI in mix to export the backing with the vocal.

**Calibrate rhythm input.** Open latency calibration in the rhythm settings. Choose **Calibrate by ear** and tap each accent through the first pass and the slower and faster checks. Choose **Test visuals** and adjust the visual offset until each note reaches the line on the accent. Choose **Save calibration** to store both offsets for the current device.

**Play your first song.** Import [Morning.mid](docs/Morning.mid), double-click to play and switch between the piano roll and score. Compare the melody with the bass in the same measure. Press `F1` for the interface tour or open the Chinese Music Workshop. Its [26 lessons](docs/FuFumidi-course.md) and [offline manual](docs/FuFumidi-manual.html) are in Chinese. Download the HTML file to read it locally. The public build offers written lessons, four-beat previews and exercises without recorded narration.

| Task | How to start |
| --- | --- |
| Keep the songs you like | Autoplay reuses one temporary tab. Double-click to keep it. Use **+** to choose a song and search all tabs by song or group. Right-click to pin, group or close several tabs. Files remain in your library. |
| Compare vocal edits | Select a phrase, preview the reference or voicebank and check phonemes and transitions. Render changed phrases and compare takes with A/B. |
| Change voices by section | Choose a start point and preview up to 15 seconds. Set lead, harmony level and pitch for each section. Save a `.fufucover` draft and relink moved audio. Keep audio and models separately. Check transitions before exporting stems and the mix. |
| Make a performance video | Try Stone Steps (concept by **音跃Animato**), Neo Trail (concept by **Maple-Kaede**), Waterfall or Dashboard. Preview dense passages and tempo changes before export. |
| Generate MIDI or transcribe a batch | Open [Settings → AI setup](docs/AI-ACCESS.md). Pause a batch, retry one file or recheck a retained reply in the current session. |
| Change key bindings | Search settings by action or key combination. Record, clear or reset a shortcut and resolve conflicts. System-wide bindings are enabled separately. |

Default shortcuts include `Ctrl+T` to choose a song, `Ctrl+W` to close, `Ctrl+Shift+T` to reopen, and `Ctrl+Tab` or `Ctrl+Shift+Tab` to cycle. `Ctrl+K` opens the command palette.

**Transcription and scores.** Dettato 2.0.1 works offline. Confirm the model before resuming an older queue. Export MusicXML from Convert to share melodic parts, lyrics, tempo changes, key and meter. The full score omits drums and markers.

**GPU support.** Choose CUDA for NVIDIA, ROCm for supported AMD devices or XPU for supported Intel devices. DirectML accelerates compatible ONNX models. The Piano CRNN ONNX option runs on CPU. Check the [device guide](docs/gpu.md) and [GPU packages](https://github.com/qdTXTbp/FuFumidi/releases/tag/gpu-v2). Model, driver and device support vary. Check the backend reported by the task. Install GPU packages separately. Use Settings → Updates to update the app.

**What leaves your computer?** Built-in transcription and editing run locally. Updates, optional downloads, online plugin listings and cloud sync use the network. The assistant is off by default. If you select a remote provider and confirm a job, prompts or selected audio are sent to that provider and charges may apply. A custom adapter controls its own network access.

### What it does

- **Audio to MIDI** with general and piano transcription. Separate or repair a recording before transcription if needed.
- **MIDI editor** with a full piano-roll, CC automation lanes, drums, macros, a logic editor and a list editor.
- **Playback and visualization** with a Synthesia-style waterfall, spectrum, waveform, real-time chord reading and MIDI hardware output.
- **Analysis** that produces key, chord, density and statistical summaries of a song.
- **Score engraving** through Verovio, with automatic clefs and octaves, MusicXML import, and PDF export.
- **Conversion and video export** that renders MIDI back to audio (WAV / MP3 / FLAC / OGG) or to MP4 with synchronized visualization.
- **Film scoring** support: SMPTE timecode, embedded video track, and two-way clicking between score and piano-roll.

### Highlights

- Built-in models run offline. Optional engines (`YourMT3+`, `MIROS` and `hFT-Transformer`) are available through Resources.
- Vue 3 + TypeScript + Vite renderer, rebuilt from the original monolithic renderer.
- Six primary areas (Home / Music / Rhythm / Workspace / Create / Resources), hash-routed sub-tabs, four interface languages, 12 built-in themes, custom accent and image themes, `Ctrl+K` command palette, guided tour and Music Workshop, and a unified static + motion wallpaper library.
- Plugin sandbox that runs third-party code inside its own worker.
- Integrity check and one-click repair for the bundled runtime.
- [Signed hot patches](docs/HOTPATCH.md) for small engine fixes.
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
| Rhythm | Free play, ranked challenges, themes, chart creation, community stages, scores and replays. |
| Workspace | Edit (including lyrics and arrangement), Analyze, Tuning, Cover and Dialogue. In **Edit → Arrange**, check mute and solo, then choose **Tools → Export arrangement as MIDI** and save under a new filename. |
| Create | Transcribe, Render, Score recognition and Convert. Transcribe also offers an optional assistant. |
| Resources | Models, soundfonts, storage, plugins and diagnostics. |
| Appearance (drawer) | Themes, accent colour, wallpapers, font size, density, UI scale, language, reduced motion. |
| Settings | Sound, GPU, features, AI setup, shortcuts, cloud sync, updates and feedback. |

---

## Transcriber

Install optional models under **Resources → Model Manager**. Once the models and dependencies are installed, you can process files offline.

| Mode | Models | Use |
| --- | --- | --- |
| Universal | Dettato, MuScriptor, YourMT3+, MIROS | Transcribe multiple instruments. Depending on the model, adjust onsets, velocity, silence filtering and drum review. |
| Piano | Piano CRNN, CRNN ONNX (CPU), Aria-AMT, Transkun, hFT-Transformer | Check quiet passages, repeated notes and legato. Pedal controls depend on the model. |
| Audio processing | Demucs, SCNet Tran Small, SCNet Masked Small and others | Separate or restore audio. Both SCNet models produce vocals, drums, bass and a fourth stem for the remaining instruments. |

MuScriptor can recheck suspected gaps in the drum part. With MuScriptor or MIROS, use Dettato to recheck drums alone or drums and instruments together. MuScriptor disables the combined option when you choose instruments manually. Drum review requires a recording sampled at **40 kHz or higher**. Check dense percussion and similar instruments against the recording. The selected soundfont or instrument determines the timbre of MIDI playback.

For images and PDFs, select pages and preview the recognized score. [Notelia](https://huggingface.co/HMSOFT/notelia-omr-line) handles single-line, monophonic staves and is limited to noncommercial use. Review polyphony, ties across systems and faint scans manually.

The engine layer is spread across a small family of Python modules so a specific transcriber can be swapped without touching the UI:

- `engine/engine.py` - front door and dispatch.
- `engine/engine_dettato.py`, `engine/engine_muscriptor.py`, `engine/engine_aria.py`, `engine/engine_pt.py`, `engine/engine_transkun.py` - per-model inference; `engine/engine_msst.py` - MSST source separation.
- `engine/pause_gate.py` - the file-flag pause/resume gate shared by every streaming transcriber (MuScriptor token stream, Dettato segment boundaries, the batched piano forward loop).
- `engine/engine_gpu.py` detects devices and selects available inference backends.
- `engine/smart_midi.py` - post-transcription correction and smart cleanup.
- `engine/midi_post.py`, `engine/midi_edit.py` - shared MIDI utilities used by the editor and by plugins.
- `engine/deps.py` - dependency check and auto-repair.
- `engine/diag.py` - diagnostic export for support reports.

See the [transcription tests](engine/tests/test_workstation_fidelity.py) for checks on timing, drum review and piano controls.

---

## Singing, voice conversion and dialogue

**Tuning supports DiffSinger only.** Older tuning models and bindings are incompatible. Only basic notes and lyrics transfer from older tuning projects. The original project and voicebank files remain on disk. Choose a singer again, render and save a new copy.

1. Open **Resources → Model Manager → DiffSinger** and read the source and terms. The catalog lists **19 original singers and 160 character packs** (89 Genshin Impact, 71 Honkai: Star Rail) for on-demand installation. Other entries lead to authors or indexes. You can also select a DiffSinger singer and matching vocoder from an extracted OpenUtau folder.
2. Preview a single syllable to check the local setup. For Chinese voicebanks, try `DIFFS ZH` in the **Starter project**. Edit lyrics, phonemes, pitch and expression by phrase. Use `+` on an adjacent note to extend a syllable, `AP` for a breath and `SP` for a rest.
3. Preview with **Quick**, then listen with **Track settings**. Preview level matching and click and clip protection are optional. Export **Final WAV** or keep raw stems. To prepare a singer you have the rights to train, pair WAV recordings with LAB labels and export a job sheet for an external trainer.

**Cover**　Import a recording, choose an RVC voice, review phrases and mix. Compare the converted vocal with the original, redo a passage and align the vocal with the backing track.

**Dialogue**　Choose a local GPT-SoVITS voice, supply an authorized reference WAV and transcribe the words in it. Preview and redo individual lines, then export one WAV or insert it into the arrangement.

**Before downloading**　Review the terms for [singers and vocoders](docs/diffsinger-resources-7.8.md) and [speech and cover resources](docs/voice-sources-7.8.md) (Chinese). The catalog offers 13 GPT-SoVITS weight pairs, 1,376 RVC character voice and index pairs and 7 basic voices. The [1,265 new RVC pairs](docs/rvc-catalog-782.md) are for noncommercial fan works only. Give the required credit and do not redistribute the models. Lang and Ji prohibit voice conversion of their output and public access to the singers through APIs or network services.

Of the 160 fan-made DiffSinger character packs, we tested two locally with single syllables (Furina and Sparkle). All 160 are restricted to noncommercial fan works. Do not redistribute them, and credit the model trainer when publishing videos. Other packs have their own terms. These weights, reference recordings and private user audio are excluded from the app.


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
- Choose 720p or 1080p for video.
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
- The base installer includes Dettato 2.0.1 and the CPU inference runtime. GPU support and other models are optional.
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
- **GPU runtime** detects accelerators and checks backend availability. CPU execution remains available. See the [device guide](docs/gpu.md).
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
- Python 3.12 on Windows x64 to match the GPU packages. The `engine/deps.py` script can detect and repair what is missing.
- Optional: Rust toolchain (`rustc` / `cargo`) for `npm run build:rust`.
- Optional: CUDA toolkit or WSL + MSVC for GPU builds; MSVC is required for the Rust core.

### Installing

Select a Windows installer from [GitHub](https://github.com/qdTXTbp/FuFumidi/releases/latest) or [CNB](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases). Check that the release version matches before switching mirrors.

The bundled Kachina updater handles in-app updates: it chooses a differential or full package, verifies the signed update metadata, backs up program files and the library, then restarts into the new version and waits for a startup confirmation. If the new version fails to start or confirm, the previous version and library are restored and relaunched automatically. If the updater is unavailable or a fallback is needed, use the full installer from the release page. Save projects and back up important files before upgrading.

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

# Base installer (Dettato and CPU Torch)
npx --no-install electron-builder --config electron-builder.base.yml

# Source archive (7z -mx9)
npm run pack:source

# Rust core
npm run build:rust
```

Before running any of the installer commands, place the large binaries in the expected locations. The build scripts assume:

- `resources/` - Python runtime, `elevate.exe`, and any platform-specific helpers.
- `models/` - transcription model weights (Dettato, piano transcriber, Demucs).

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

- [Dettato](https://github.com/kobimusic/dettato) by KobiMusic provides four-stage transcription under Apache-2.0.
- [piano-transcription-inference](https://github.com/qiuqiangkong/piano_transcription_inference) / the CRNN model
  published on [Zenodo](https://zenodo.org/record/4034264) — the piano-specific transcriber
- [Dettato](https://github.com/kobimusic/dettato) for multi-instrument transcription and [Piano CRNN ONNX](https://huggingface.co/stelee/piano-transcription-onnx) for piano
- [MuScriptor](https://github.com/muscriptor/muscriptor) — the MuScriptor model family
- [Aria-AMT](https://github.com/EleutherAI/aria-amt) (EleutherAI) and `aria-utils` — the Aria chain
- [Transkun](https://github.com/Yujia-Yan/TransKun) — the transkun transcriber
- [Demucs](https://github.com/facebookresearch/demucs) (Meta) — vocal / accompaniment separation
- [MSST](https://github.com/ZFTurbo/Music-Source-Separation-Training) via [pymss](https://pypi.org/project/pymss/) —
  the extra separation models (BS-RoFormer, Mel-Band-RoFormer, HTDemucs, MDX23C, SCNet, Bandit, Swin-UperNet configs)
- [Beat This!](https://github.com/CPJKU/beat_this) — beat grid detection

### Singing synthesis

- [OpenUtau](https://github.com/stakira/OpenUtau) (MIT) — DiffSinger voicebank format and phoneme handling.
- [DiffSinger](https://github.com/openvpi/DiffSinger) ecosystem (openvpi) and the
  [NSF-HiFiGAN vocoder](https://github.com/openvpi/vocoders) — AI singing synthesis
- [pypinyin](https://github.com/mozillazg/python-pinyin) — Chinese lyrics to phonemes
- [CHiAKi](https://huggingface.co/chiakic/chiaki-diffsinger) is an optional DiffSinger voicebank downloaded separately. Review the author's terms for attribution and distribution.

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
