# PDF Read-Aloud — Design

Date: 2026-12-17
Status: approved by owner 2026-12-18

## Intent and why

Long PDFs, of any length, are tiring to read, and most PDF viewers have no
good read-aloud feature. This tool reads a PDF out loud **word for word**. It
doesn't summarize or rewrite anything, so you can take in the exact content
while doing something else (for example, revising for an exam), or follow
along on screen with your eyes.

It goes in a new **public GitHub repo** as a portfolio project. The owner
will use it personally and also wants to **send someone a link** so they can
try it right away, with nothing to install and no account.

## Who uses it, and how

1. **Follow-along (laptop):** the PDF is shown on screen and the sentence
   being read is highlighted, so the eyes track the voice.
2. **Background (phone or laptop):** start it and listen while doing
   something else. Browsers on phones usually stop live speech when the
   screen locks, so this mode is mainly served by **downloading an MP3**
   that plays like a podcast.

## Goals (v1)

- Upload a PDF (drag-and-drop or file picker) and see its pages rendered.
- **Click any word to start reading from exactly that word** (owner's
  decision). It reads from the clicked word to the end of that sentence,
  then continues sentence by sentence. Highlighting stays sentence-level.
  This is the most important feature: sentences in real PDFs often span
  several lines, columns or pages, so jumping back to the sentence start
  would feel wrong. Because Kokoro has no word timings, a click generates
  a fresh clip starting at the clicked word.
- Highlight the sentence currently being read, and auto-scroll to keep it
  in view (unless the user has scrolled away on purpose).
- Player controls: play/pause, back 10s, forward 10s, previous/next
  sentence, playback speed (0.5×–2×).
- **Natural-sounding voices that the listener can choose**, not one flat
  robotic voice. Voice choice and speed are remembered between visits.
- Speech starts within a few seconds of pressing play: audio is created
  sentence by sentence and buffered ahead, not rendered for the whole
  document first.
- Optional **"Download MP3"** for the whole document, or from the current
  position to the end, with a progress bar.
- Works on desktop Chrome/Edge/Safari/Firefox and on mobile browsers
  (follow-along works on mobile; background listening uses the MP3).
- Hosted free on GitHub Pages; the PDF **never leaves the user's device**.
- A clean README with a live demo link, a GIF, and a short note on how it
  works (this is a portfolio piece).

## Non-goals (v1)

- AI "explain this line" or Q&A (planned for phase 2).
- Video or camera input: scanning notebook pages from a video (phase 3).
- Scanned or image-only PDFs that have no text layer (OCR). v1 detects these
  and shows a clear message instead of failing silently.
- A desktop app, a browser extension, or reading arbitrary webpages (possible
  later, reusing the same voice engine).
- Languages other than English.
- Accounts, a backend, or a cloud library of documents.

## Anti-goals (failure even if it "works")

- It changes the content: summarizing, skipping real text, or reordering it.
- It sounds monotonous and robotic, so nobody wants to listen for 30 minutes.
- Someone opens the link and has to sign up, paste an API key, or install
  something before hearing anything.
- Starting from a chosen line is clumsy or imprecise.

## Approaches considered

- **A. Website with PDF upload (chosen).** Shareable as a link, nothing to
  install, works on phones, and "click a line to start there" is natural
  because the page is visible. Downside: it only reads what you give it.
- **B. Desktop menu-bar utility (like Handy / Wispr Flow).** Reads selected
  text anywhere via a hotkey. Rejected for v1: it can't be shared as a link,
  needs installing (and Mac warnings for unsigned apps), and has no good way
  to show where you are in a document.
- **C. Browser extension.** "Read from here" on any webpage. Rejected for
  v1: harder to share, and PDFs need extra handling.

The owner chose **A**. The voice engine is kept as a separate module so B or
C can wrap it later.

## Decided "how"

These are the builder-facing technical choices, made during design:

- **Static single-page app**, no backend: Vite + TypeScript + React,
  deployed to GitHub Pages through a GitHub Actions workflow.
- **PDF rendering and text:** `pdfjs-dist` (Mozilla pdf.js), rendering each
  page canvas plus its text layer. Pages are rendered lazily as they scroll
  into view so documents with hundreds of pages stay fast.
- **Voices:** Kokoro TTS (open-source, Apache-2.0), run in the browser via
  `kokoro-js` inside a **Web Worker**. It offers several US/UK English voices
  (male and female). Measured on an Apple M5 Max, as seconds of work per
  second of speech: WASM q8 1.13 (too slow to listen live), WebGPU fp32 0.07.
  WebGPU fp16 was as fast but its audio was badly off. So:
  - **Live listening** uses WebGPU with the full model (326 MB), downloaded
    only when the user presses "Get natural voices (326 MB, one time)". The
    browser normally keeps it, and later visits load it without asking.
  - **Phones, and browsers without WebGPU,** use the device's own voices for
    live listening. For an MP3 they can use the smaller WASM q8 model (92 MB),
    which is slow; the size and estimated time are shown first.
- **Instant start:** the browser's built-in `speechSynthesis` voices work
  right away, before or without the natural voice download. When the natural
  voice is ready, reading switches to it at the next sentence boundary.
- **Sentence splitting:** `Intl.Segmenter` (sentence granularity) over the
  text extracted from each page. Each sentence keeps a mapping back to its
  text-layer spans so it can be highlighted and clicked.
- **Playback model:** a queue of sentences. The worker generates audio for
  the current sentence plus a look-ahead buffer (for example the next 3–5),
  played as one `HTMLAudioElement` clip per sentence (WAV blob), so speed
  changes keep the pitch (`preservesPitch`) and seeking works.
- **Back/forward 10s:** seek within the audio already generated. If the
  jump crosses into sentences not generated yet, jump to the start of the
  sentence that contains the target time (estimated from the durations so
  far), then continue.
- **MP3 export:** generate every sentence in order (in the worker), join
  them with short pauses, and encode to MP3 in the browser (e.g. `lamejs`
  or a WASM encoder). Show progress and allow cancelling.
- **Settings and resume:** voice, speed, and the last position per document
  (keyed by a hash of the file) are stored in `localStorage`, so reopening
  the same PDF offers "Resume from page X".
- **One voice picker, two kinds of voices:** it lists the Kokoro voices
  and the device's own good voices together. Those include Microsoft
  "Natural" voices in Edge, and Apple "Enhanced/Premium" voices on Mac and
  iPhone, which are free and often very good. Low-quality system voices are
  hidden by default. Each voice has a short "preview" button. System voices
  that are generated on a server (`localService === false`, e.g. Edge
  "Online (Natural)") are labeled **online** in the picker, because the
  text being read is sent to that company.
- **Slow devices (decision 1a, approved):** on first use,
  run a quick speed check by generating one sentence with the natural voice, once downloaded. If it is
  fast enough for live playback, use it. If not, default to the best
  system voice and show a short note: "Natural voices are slow on this
  device. Best results: make the MP3 on a laptop." MP3 export on a slow
  device still works, but it warns about the estimated time first. No
  backend in v1.
- **Media Session API:** set the title and play/pause/seek handlers, so
  phone lock-screen and laptop media keys control playback where the
  browser allows it.

## Text cleanup (must not change the content)

PDF text often has artifacts that make reading aloud sound broken. v1 does
**only** these fixes:

- Join words hyphenated across line breaks ("informa-\ntion" → "information").
- Join lines that belong to the same sentence; keep paragraph breaks as
  pauses.
- Skip lines that repeat on most pages in the same position (running
  headers, footers, page numbers). This can be turned off in settings if it
  ever removes real content.

Nothing else is removed or rewritten.

## Left to the builder

- Exact layout and visual design (a sticky player bar at the bottom with the
  PDF above is the expected shape).
- Which Kokoro voices to show and how they're labeled ("Warm female (US)",
  and so on), the default voice, and preview samples.
- Look-ahead buffer size, worker message protocol, caching details.
- Repo name (working name: `pdf-read-aloud`), license (MIT suggested),
  testing approach and tooling.
- Handling for multi-column layouts and tables: best effort using pdf.js
  text order; no special layout analysis in v1.

## Later phases (for context only, not to be built now)

1. **Phase 2: Explain this line.** Select or click a sentence, ask
   "what does this mean?", and get an AI explanation. The user brings their
   own API key (e.g. Claude), so the public link stays free.
2. **Phase 3: Video to audio.** Record a video while flipping through
   notebook pages, pick out the steady frames, read the text from them
   (OCR / vision model), then feed it into the same reader.
3. Possible desktop or extension wrapper around the same voice engine.
