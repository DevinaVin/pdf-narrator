# PDF Narrator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A static website (`pdf-narrator`, on GitHub Pages) that reads an uploaded PDF aloud word for word. Click any word to start there, see the sentence being read highlighted, choose a natural voice, and download an MP3.

**Architecture:** A Vite + React + TypeScript single-page app with no backend. pdf.js extracts text into a word-level document model (`DocText`) that keeps a reference back to the text-layer position of every word. A `Player` reads sentences from a `Position`. It gets audio from a `VoiceEngine`: Kokoro in a Web Worker (buffer engine), the browser's `speechSynthesis` (live engine), or a fake engine used in tests. Pure logic (cleanup, segmentation, timeline, voice filtering, settings) is unit-tested. The UI is covered by Playwright with the fake engine.

**Tech Stack:** Vite 6, React 19, TypeScript (strict), `pdfjs-dist` 5, `kokoro-js` (model `onnx-community/Kokoro-82M-v1.0-ONNX`, WebGPU fp32 for live, WASM q8 for MP3 only where WebGPU is missing), `@breezystack/lamejs` (MP3), Vitest + jsdom, Playwright, `pdf-lib` (dev only, to generate test fixtures). Deploy with GitHub Actions to Pages.

**Spec:** `docs/superpowers/specs/2026-12-17-pdf-read-aloud-design.md`

## Global Constraints

- No backend, no accounts, no API keys. The PDF bytes and extracted text must never be sent over the network. The only network requests allowed are for the app's own files and the Kokoro model from the Hugging Face CDN.
- Content must not change. The only text changes allowed: Unicode NFKC normalization (which turns ligatures like "ﬁ" into "fi"), joining words hyphenated at line ends, joining lines into sentences, and skipping repeated headers/footers/page numbers. Header/footer skipping can be turned off in settings.
- English only. Kokoro voices are limited to the `a*`/`b*` (US/UK) voice ids.
- Speed range 0.5×–2×, step 0.1. Back/forward jumps are exactly 10 s.
- Vite `base` is `/pdf-narrator/`.
- System voices with `localService === false` are shown with the label suffix ` · online`.
- Commits use the owner's GitHub noreply email (set it in local git config in Task 1; the owner provides the address).
- Error copy, exact:
  - no text layer → "This PDF looks like a scanned image, so there's no text to read. Scanned PDFs aren't supported yet."
  - password → "This PDF is password-protected. Remove the password and try again."
  - corrupt → "Couldn't open this file as a PDF."

## Review Focus

1. **Scanned or partly scanned PDFs.** Expect a clear message when there is no text at all. Pages with no text are skipped silently, and nothing crashes. *(Task 3 test)*
2. **Password-protected or corrupt files.** Expect the exact error copy above, and the drop zone stays usable for another file. *(Task 3 test)*
3. **Clicking a word in a sentence that began on the previous page.** Speech starts at the clicked word, not the start of the sentence, and the page does not jump backwards. *(Task 5 test)*
4. **Changing voice or speed while playing.** Speed applies to the current clip right away. A new voice applies from the next sentence. There is never double audio and playback never restarts from the top. *(Task 5 test)*
5. **Odd characters:** ligatures (ﬁ), smart quotes, bullets "•", and soft hyphens. They are spoken naturally ("fi", no "bullet"), and highlighting still lines up. *(Task 2 test)*

---

## File Structure

```
index.html, vite.config.ts, tsconfig.json, package.json, playwright.config.ts
.github/workflows/deploy.yml        build + test + deploy to Pages
scripts/make-fixtures.ts            generates tests/fixtures/*.pdf with pdf-lib
src/main.tsx, src/App.tsx           app shell + state wiring
src/text/types.ts                   DocText, Sentence, Word, Position, RawPage
src/text/extract.ts                 pdf.js → RawPage[]
src/text/cleanup.ts                 RawPage[] → Line[] (NFKC, header/footer skip)
src/text/segment.ts                 Line[] → DocText (words, dehyphenation, sentences)
src/tts/types.ts                    Voice, VoiceEngine
src/tts/voices.ts                   labels/filtering for Kokoro + system voices
src/tts/systemEngine.ts             speechSynthesis (live)
src/tts/kokoro.worker.ts            kokoro-js inside a worker
src/tts/kokoroEngine.ts             worker client (buffer)
src/tts/fakeEngine.ts               test engine, enabled by ?engine=fake
src/tts/speedCheck.ts               real-time factor measurement
src/audio/wav.ts                    Float32 PCM → WAV Blob
src/player/timeline.ts              pure: seekBy, textFrom, estimate durations
src/player/Player.ts                orchestration, look-ahead, Media Session
src/export/mp3.ts                   PCM → MP3 Blob
src/export/exportDoc.ts             synthesize range → MP3 with progress/cancel
src/storage/settings.ts             localStorage settings + per-file resume
src/ui/DropZone.tsx, PdfView.tsx, PageView.tsx, PlayerBar.tsx,
src/ui/VoicePicker.tsx, ExportDialog.tsx, Notice.tsx, styles.css
tests/unit/*.test.ts, tests/e2e/*.spec.ts, tests/fixtures/*.pdf
```

## Core types (defined in Task 2, used everywhere)

```ts
// src/text/types.ts
export interface RawItem { str: string; x: number; y: number; h: number; hasEOL: boolean }
export interface RawPage { index: number; height: number; items: RawItem[] } // index 0-based
export interface Ref { page: number; item: number; start: number; end: number } // offsets in RawItem.str
export interface Word { spoken: string; refs: Ref[] }       // >1 ref when dehyphenated across lines
export interface Sentence { words: Word[]; paragraphEnd: boolean }
export interface DocText { sentences: Sentence[]; pageCount: number; skippedLines: number }
export interface Position { s: number; w: number }           // sentence index, word index in it
```

---

### Task 1: Project scaffold, CI deploy, fixtures

**Files:** Create everything in the top block of File Structure, plus `src/App.tsx` (a placeholder heading "PDF Narrator"), `.gitignore`, `LICENSE` (MIT, owner's GitHub name), and a stub `README.md`.

**Interfaces:**
- Produces: `npm run dev | build | test | test:e2e | fixtures`. Fixtures in `tests/fixtures/`:
  - `notes.pdf`: 3 pages; header "Biology Notes" on every page, page number footer; "informa-" / "tion" hyphenated across lines on p1; one sentence starting at the end of p1 and finishing on p2; a "ﬁ" ligature; a "•" bullet line.
  - `scanned.pdf`: one page with only a drawn rectangle.
  - `locked.pdf`: `notes.pdf` encrypted with a user password. If pdf-lib can't encrypt, commit a small pre-made locked PDF and note its origin in `scripts/make-fixtures.ts`.
  - `corrupt.pdf`: the bytes `%PDF-1.7 garbage`.

- [ ] **Step 1:** `git init`. Set `git config user.email "<owner noreply>"` and `user.name`. Scaffold Vite react-ts. Add deps and strict TS. Set `base: '/pdf-narrator/'`.
- [ ] **Step 2:** Write `tests/e2e/smoke.spec.ts`. It loads `/` and expects the heading "PDF Narrator". Run `npm run test:e2e`: it should FAIL before App renders the heading, then PASS after.
- [ ] **Step 3:** Write `scripts/make-fixtures.ts` and run `npm run fixtures`. Expected: the 4 files exist.
- [ ] **Step 4:** Write `deploy.yml`. It runs on push to `main` with these steps: `npm ci`, `npm test`, `npx playwright install --with-deps chromium`, `npm run test:e2e`, `npm run build`, `actions/upload-pages-artifact` (`dist`), `actions/deploy-pages`.
- [ ] **Step 5:** Commit: `chore: scaffold pdf-narrator`.

### Task 2: Text model (extract → cleanup → segment)

**Files:** Create `src/text/{types,extract,cleanup,segment}.ts`, `tests/unit/{cleanup,segment}.test.ts`, `tests/unit/pipeline.test.ts` (runs on `notes.pdf` through pdf.js in Node).

**Interfaces:**
- Produces:
  - `extractPages(data: ArrayBuffer, opts?: {password?: string}): Promise<{doc: PDFDocumentProxy; pages: RawPage[]}>`. Throws `PdfError` with `code: 'password' | 'corrupt'`.
  - `cleanupPages(pages: RawPage[], opts: {skipHeaders: boolean}): {lines: Line[]; skippedLines: number}` with `Line = {page: number; parts: {item: number; start: number; end: number; text: string}[]; gapAfter: number}`.
  - `buildDocText(lines: Line[], pageCount: number, skippedLines: number): DocText`.
  - `loadDocText(data, opts)` combines the three.
  - `wordAt(doc: DocText, ref: {page: number; item: number; offset: number}): Position | null`.

Rules the tests pin:
- Lines: split items into lines on `hasEOL` or a y-change of more than 0.5 × item height.
- Header/footer: a line in the top or bottom 8% of the page height whose text, with digits replaced by `#` and whitespace collapsed, appears on ≥ 50% of pages (and at least 3 pages) is skipped. A line that is only a number in those bands is also skipped.
- Paragraph end: when the vertical gap to the next line is > 1.5 × line height, or at the end of the page's last line if the next page starts with a capital letter after a gap. Paragraph end forces a sentence boundary.
- Dehyphenation: a word ending in `-` at the end of a line, followed by a lowercase word, merges to one `Word` with 2 refs and `spoken` without the hyphen. Soft hyphens (U+00AD) are removed from `spoken`.
- `spoken` is NFKC-normalized. A token that is only bullet punctuation (`•·▪‣◦-`) is kept in refs but with `spoken: ''`, and is never read.
- Sentences: `Intl.Segmenter('en', {granularity: 'sentence'})` over the joined spoken text of each paragraph, mapped back to word indices.

- [ ] **Step 1: failing tests** (`cleanup.test.ts`, `segment.test.ts`, using hand-built `RawPage` objects):
  - `skips repeated header and page numbers`: 4 pages with "Biology Notes" at y near the top and "1".."4" at the bottom → no line text contains "Biology Notes"; `skippedLines === 8`.
  - `keeps headers when skipHeaders is false` → `skippedLines === 0`.
  - `merges hyphenated word across lines`: lines "the informa-" / "tion age." → a word with `spoken === 'information'` and `refs.length === 2`.
  - `normalizes ligature`: "ﬁsh" → spoken "fish", and the ref covers `[0,3)` of the original item string (the ligature is 1 code unit).
  - `bullet not spoken`: "• Cells divide." → the sentence's spoken text is "Cells divide."
  - `sentence spanning pages`: last line of p0 "The cell" + first line of p1 "divides fast." → one sentence whose words have refs on pages 0 and 1.
  - `wordAt maps offset to position`: in sentence 0, the offset inside the third word → `{s: 0, w: 2}`.
- [ ] **Step 2:** `npm test`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement the four modules. In Node tests, load pdf.js through `pdfjs-dist/legacy/build/pdf.mjs`.
- [ ] **Step 4:** Add the `pipeline.test.ts` assertions on `notes.pdf`: no "Biology Notes" spoken; "information" spoken once; `extractPages(locked)` rejects with code `password`; `corrupt` rejects with code `corrupt`; `scanned` gives `sentences.length === 0`. Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: word-level text model from PDF`.

### Task 3: Upload and PDF view (render, click, highlight)

**Files:** Create `src/ui/{DropZone,PdfView,PageView,Notice}.tsx` and `styles.css`. Modify `App.tsx`. Test: `tests/e2e/view.spec.ts`.

**Interfaces:**
- Consumes: `loadDocText`, `wordAt`, `DocText`, `Position`.
- Produces: `<PdfView doc pdf current={Position|null} onWordClick={(p: Position) => void} />`. It sets `data-testid="page-{n}"` on each page.

Decisions:
- `PageView` renders the canvas and pdf.js `TextLayer` only when it is within 1 viewport of the screen (`IntersectionObserver`), and frees the canvas when it is far away. That keeps 300+ page files light.
- Text layer spans map 1:1 to `RawItem` (`item` index = span order). Add `data-item` to each.
- Click → `document.caretPositionFromPoint` (with `caretRangeFromPoint` as fallback) → `{page, item, offset}` → `wordAt`.
- Highlight the current sentence with the CSS Custom Highlight API (`CSS.highlights.set('reading', new Highlight(...ranges))`), building Ranges from the refs. If the API isn't available, add the class `.reading` to the covered spans.
- Auto-scroll keeps the highlight in view. It pauses for 5 s after any user scroll or wheel event, and resumes on play or click.
- Errors use the Global Constraints copy, shown in `<Notice>`. The drop zone stays active. For password errors, no password prompt in v1.

- [ ] **Step 1: failing e2e tests:**
  - `renders pages and hides header text from reading` (page-0 visible)
  - `clicking a word highlights its sentence`: click "divides" on page 1 → the spoken sentence text is exposed as `window.__reading` (set only in `?engine=fake` mode) and equals "The cell divides fast."
  - `scanned pdf shows message`
  - `locked pdf shows message`
  - `corrupt pdf shows message, then notes.pdf loads fine`
- [ ] **Step 2:** `npm run test:e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement. Until Task 5, `App` holds `current` in state and sets it on click.
- [ ] **Step 4:** `npm run test:e2e`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: render PDF with clickable, highlighted text`.

### Task 4: Voice engines and voice list

**Files:** Create `src/tts/{types,voices,systemEngine,kokoro.worker,kokoroEngine,fakeEngine,speedCheck}.ts` and `src/audio/wav.ts`. Tests: `tests/unit/{voices,wav}.test.ts`.

**Interfaces:**
```ts
export interface Voice { id: string; label: string; engine: 'kokoro'|'system'; online: boolean }
export interface Clip { samples: Float32Array; sampleRate: number }
export type VoiceEngine =
  | { kind: 'buffer'; voices(): Voice[]; ready(): Promise<void>; onProgress(cb: (frac: number) => void): void;
      synthesize(text: string, voiceId: string, signal: AbortSignal): Promise<Clip> }
  | { kind: 'live'; voices(): Voice[];
      speak(text: string, voiceId: string, rate: number, signal: AbortSignal): Promise<void> }
export function systemVoices(list: SpeechSynthesisVoice[]): Voice[]   // voices.ts
export const KOKORO_VOICES: Voice[]                                     // voices.ts
export function toWav(clip: Clip): Blob                                 // wav.ts (16-bit PCM mono)
export function measureRealtimeFactor(e: BufferEngine, voiceId: string): Promise<number> // gen secs / audio secs
export const LIVE_OK_FACTOR = 0.6
```
- `systemVoices` keeps only `lang` starting with `en`. It hides voices whose names match `/compact|eSpeak|Google (?!.*Natural)/i` unless none remain. It sorts names matching `/Natural|Enhanced|Premium|Neural/i` first, and adds ` · online` when `localService === false`.
- **Voice modes (owner's decision, replaces the WASM-for-everything plan):** live natural voices use `{dtype: 'fp32', device: 'webgpu'}` (326 MB), loaded only after the user asks. MP3 export without WebGPU uses `{dtype: 'q8', device: 'wasm'}` (92 MB). `fp16` is not used: its audio was badly off.
```ts
export type KokoroMode = 'webgpu' | 'wasm'
export const MODEL_MB: Record<KokoroMode, number> = { webgpu: 326, wasm: 92 }
export function naturalLiveSupported(): Promise<boolean>        // WebGPU adapter present and not a phone or tablet
export function modelCached(mode: KokoroMode): Promise<boolean>  // all needed files already in the browser's cache
export function createKokoroEngine(mode: KokoroMode): BufferEngine & { dispose(): void } // loads nothing until ready() is called
export function splitForVoice(text: string, maxChars?: number): string[]  // voices.ts
```
- **No lost words:** Kokoro silently truncates long input. `splitForVoice` cuts long text at clause punctuation, then at spaces, into pieces that fit, and engines join the pieces into one clip. The system engine speaks long sentences in pieces too, because some browsers cut off long utterances. Joining the pieces gives back exactly the same words.
- The onnxruntime wasm files are served from the app's own build. Model files and voice files are the only requests to Hugging Face.
- `KOKORO_VOICES`: `af_heart` "Heart, warm (US, female)" (the default), `af_bella`, `af_nicole`, `am_michael`, `am_fenrir`, `bf_emma`, `bf_isabella`, `bm_george`, `bm_fable`. The builder writes the labels in the same style. Ids come from `tts.list_voices()` at runtime, filtered to this list.
- The worker loads `KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {dtype, device, progress_callback})` for its mode and posts progress across all files. `synthesize` → `tts.generate(text, {voice})` → `{audio, sampling_rate}`. Requests are served in order, and an aborted request is dropped.
- `fakeEngine` (buffer) returns silence that lasts `0.06 s × text.length` after a 10 ms delay. It appends each text to `window.__spoken`.

- [ ] **Step 1: failing tests:** `voices.test.ts`: hides eSpeak, marks online, ranks "Microsoft Aria Online (Natural)" first, keeps a fallback when everything is low quality. `wav.test.ts`: 24000 samples at 24 kHz → Blob size 44 + 48000 bytes, header starts with "RIFF".
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Verify Kokoro by hand: `npm run dev`, call `kokoroEngine.synthesize('Hello there.', 'af_heart')` from the console, and play `toWav` → audible speech.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: kokoro, system and fake voice engines`.

### Task 5: Player, player bar, voice picker

**Files:** Create `src/player/{timeline,Player}.ts` and `src/ui/{PlayerBar,VoicePicker}.tsx`. Modify `App.tsx`. Tests: `tests/unit/timeline.test.ts`, `tests/e2e/player.spec.ts`.

**Interfaces:**
```ts
// timeline.ts (pure)
export const SECS_PER_CHAR = 0.065
export function textFrom(doc: DocText, p: Position): string           // spoken words joined from p.w to sentence end
export function seekBy(doc: DocText, durations: Map<number, number>,   // key: sentence index, value: secs at 1×
  at: {s: number; offset: number}, delta: number): {s: number; offset: number}
// Player.ts
export class Player extends EventTarget {   // events: 'position' {detail: Position}, 'state' {detail: 'playing'|'paused'|'loading'|'ended'}
  constructor(doc: DocText, engine: VoiceEngine, opts: {voiceId: string; rate: number; title: string})
  playFrom(p: Position): void; pause(): void; resume(): void; skip(deltaSecs: number): void
  nextSentence(): void; prevSentence(): void
  setRate(r: number): void; setVoice(id: string, engine?: VoiceEngine): void; destroy(): void
}
```
- `seekBy` rule: move through sentences by their duration (use the known duration, or `chars × SECS_PER_CHAR` if unknown). If the target sentence's duration is unknown, return `offset: 0`. Clamp to the start of the document and the end of the last sentence.
- Buffer path: keep clips for the current sentence plus the next 3 (`LOOKAHEAD = 3`). Each clip plays in a single reused `HTMLAudioElement` as a WAV object URL, with `playbackRate = rate` and `preservesPitch = true`. Insert 250 ms of silence after a sentence, 600 ms after `paragraphEnd`. Revoke URLs for clips that have played.
- Live path: `speak()` per sentence. `skip` uses `seekBy` estimates, always landing on a sentence start.
- `playFrom({s, w > 0})` synthesizes `textFrom`, a partial sentence, and caches it under the key `s:w`, separate from the full sentence.
- `setVoice` aborts the look-ahead and applies from the next sentence. `setRate` updates the current element right away.
- Media Session: set the title to the file name, and register handlers for `play`, `pause`, `seekbackward`, `seekforward`, `previoustrack`, and `nexttrack`.
- Engine choice at startup: start with the best system voice. If `naturalLiveSupported()` and the model is already cached, load it in the background without asking. If it is supported but not cached, show the button "Get natural voices (326 MB, one time)" and download only when pressed, with progress, cancel and retry. When the model is ready, run `measureRealtimeFactor`. If it is ≤ `LIVE_OK_FACTOR`, switch to the user's Kokoro voice (or `af_heart`) at the next sentence. Otherwise keep the system voice and show "Natural voices are slow on this device. Best results: make the MP3 on a faster computer." Where it isn't supported, show no button.
- If the browser has no usable English system voice and no natural voice yet, say so and point to the download button where available.
- PlayerBar: play/pause, −10 s, +10 s, previous/next sentence, a speed slider (0.5–2, step 0.1, showing "1.0×"), the voice picker with a ▶ preview for each voice, and a model download progress bar with "Downloading natural voices (one time)". Keyboard: Space toggles, ←/→ = ∓10 s.

- [ ] **Step 1: failing tests:** `timeline.test.ts`:
  - `textFrom` mid-sentence returns from the clicked word.
  - `seekBy +10` within known durations lands at the right offset.
  - `seekBy` crossing into an unknown sentence lands at its start.
  - `seekBy` clamps at 0.

  `player.spec.ts` (`?engine=fake`):
  - Click "divides" (a sentence that started on the previous page) → the first entry of `__spoken` is "divides fast.", and page 0 is not scrolled back into view.
  - Play continues → the next sentence is spoken.
  - Changing speed while playing → the audio element's `playbackRate` is 1.5, and `__spoken` has no repeat of the current sentence.
  - Changing voice while playing → the next entry uses the new voice (fake engine records `voiceId`), with no duplicate entries.
  - −10 s at the start stays at sentence 0.
- [ ] **Step 2:** `npm test && npm run test:e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both. Expected: PASS. By hand: in Chrome, a natural voice reads `notes.pdf` and the highlight follows along.
- [ ] **Step 5:** Commit: `feat: player with click-to-start, seeking and voice choice`.

### Task 6: Settings and resume

**Files:** Create `src/storage/settings.ts` and `tests/unit/settings.test.ts`. Modify `App.tsx` and `PlayerBar.tsx`.

**Interfaces:**
- `loadSettings(): Settings` and `saveSettings(s: Settings)`, with `Settings = {voiceId: string; rate: number; skipHeaders: boolean}`. Defaults: `af_heart`, `1.0`, `true`. Key: `pdfnarrator:settings:v1`.
- `fileKey(data: ArrayBuffer): Promise<string>`: SHA-256 hex via `crypto.subtle`.
- `saveResume(key, p: Position, page: number)` and `loadResume(key): {p: Position; page: number} | null`. Key: `pdfnarrator:resume:<hash>`. Keep at most 50 entries (drop the oldest).
- On open, if a resume entry exists, show the notice "Resume from page {page+1}?" with [Resume] [Start over]. Save the position every sentence change and on `pagehide`.
- The "Skip headers and page numbers" toggle in settings re-runs `cleanupPages` and keeps the position by the nearest word ref.

- [ ] **Step 1: failing tests:** defaults when storage is empty or corrupt JSON; round-trip; LRU cap at 50; identical bytes → same key.
- [ ] **Step 2–4:** Run `npm test` (FAIL) → implement → `npm test` (PASS). E2E: reload after clicking on page 2 → "Resume from page 2?" appears.
- [ ] **Step 5:** Commit: `feat: remember voice, speed and reading position`.

### Task 7: MP3 export

**Files:** Create `src/export/{mp3,exportDoc}.ts`, `src/ui/ExportDialog.tsx`, and `tests/unit/mp3.test.ts`.

**Interfaces:**
- `encodeMp3(chunks: Float32Array[], sampleRate: number): Blob` (mono, 64 kbps, `audio/mpeg`).
- `exportDoc(doc, engine: BufferEngine, voiceId, from: Position | null, onProgress: (done: number, total: number) => void, signal): Promise<Blob>`. It uses the same pauses as the Player (250/600 ms) and encodes incrementally, so memory stays bounded for long documents.
- The dialog offers "Whole document" and "From current position", with an estimate computed as `chars × SECS_PER_CHAR × realtimeFactor`. If the estimate is over 10 minutes, it shows a warning. It has a progress bar and Cancel. The export uses the WebGPU model where it is supported, otherwise WASM q8. If the model isn't cached yet, the dialog shows its size (326 MB or 92 MB) and downloads it only after the user confirms. If the current voice is a system voice, the export uses the Kokoro default and says so ("Device voices can't be saved to a file, so the MP3 uses the Heart voice."). The file name is `<pdf name>.mp3`.

- [ ] **Step 1: failing tests:** 1 s of a 440 Hz sine at 24 kHz → a Blob > 0 bytes whose first bytes are an MPEG frame sync (`0xFF`, then `(b & 0xE0) === 0xE0`). In `exportDoc` with the fake engine on a 3-sentence doc, `onProgress` is called 3 times and ends `(3, 3)`. Aborting stops further synthesize calls.
- [ ] **Step 2–4:** Run `npm test` (FAIL) → implement → `npm test` (PASS). By hand: export `notes.pdf` and play it in QuickTime/VLC.
- [ ] **Step 5:** Commit: `feat: download MP3`.

### Task 8: README and first deploy

**Files:** Modify `README.md`. Add `docs/demo.gif`, recorded by hand.

- [ ] **Step 1:** Write the README: a one-line pitch, the live demo link `https://<owner>.github.io/pdf-narrator/`, the GIF, and the features. Add a "Privacy: your PDF never leaves your device" section with how to check it (Network tab / go offline). Note that the voice model is downloaded once from Hugging Face. Then add how it works (one diagram line: pdf.js → text model → voice engine → player), local dev commands, the roadmap (explain-this-line, video to audio), and the license.
- [ ] **Step 2:** The owner creates the empty public repo `pdf-narrator` and sets Settings → Pages → Source to "GitHub Actions". Add the remote and push `main`.
- [ ] **Step 3:** Verify: the Actions run is green, the live URL loads, `notes.pdf` reads aloud, and the Network tab shows no request containing PDF data.
- [ ] **Step 4:** Commit: `docs: README with demo`.
