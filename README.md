<div align="center">

<img src="public/favicon.svg" width="72" alt="">

# PDF Narrator

**Open a PDF and have it read to you, starting from any word you click.**

[![Test and deploy](https://github.com/DevinaVin/pdf-narrator/actions/workflows/deploy.yml/badge.svg)](https://github.com/DevinaVin/pdf-narrator/actions/workflows/deploy.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPLv3-14594c)](LICENSE)

### [Open the app](https://devinavin.github.io/pdf-narrator/)

Free, in your browser. Nothing to install, no account, and your PDF stays on your device.

<img src="docs/screenshot.png" width="820" alt="A page of biology notes in PDF Narrator. The sentence being read is highlighted, with the clicked word in a stronger colour. Below it are the controls for speed, skipping, play and voice.">

</div>

## What it does

- **Starts at the exact word you click**, then highlights each sentence as it reads and keeps it in view.
- **Reads every word.** Nothing is summarised. Repeated headers and page numbers are skipped, and a switch turns that off.
- **Reads scanned pages too.** It recognises the text in pictures of printed English, on your device, and you can start listening while it works through a long book.
- **Natural voices**, American and British, at 0.5× to 2× speed. The voices already on your device work too.
- **Skips** 10 seconds or a sentence, back and forward. Space plays and pauses, and the arrow keys skip.
- **Remembers** your voice, your speed and your place in each PDF.
- **Saves an MP3** of the whole document, or from where you are, for listening with the screen off.

Recognising scanned pages isn't perfect. Clear print works well; formulas, drawings and tables can come out wrong, and handwriting usually does. The natural voices speak English.

## Which voice will I get?

| | Listening | Making an MP3 |
|---|---|---|
| Computer whose browser supports WebGPU | Natural voices, after one 326 MB download | The same natural voices |
| Phone, tablet or other computer | The voices on the device | A natural voice of your choice, after one 92 MB download. Slow: a long PDF can take hours |

The app asks before downloading a voice model. For a long PDF, make the MP3 on a computer and send it to your phone.

## Privacy: your PDF stays on your device

The app has no server to send a PDF to. The browser opens the file, finds the text and makes the sound itself.

There is one exception, and only if you choose it: some browsers offer voices that run on the internet. The app marks these **online**. They send the text being read to the company that provides them.

To check it yourself, open your browser's developer tools, go to the Network tab, then open a PDF and press play. With a natural voice you will see the app's own files and, the first time, the voice being downloaded from Hugging Face. After the page and voice have loaded, you can disconnect from the internet and it keeps reading.

To offer your place again, the app keeps a fingerprint of the file, the position and the time in your browser's storage. It does not keep the file, its name or its text.

## How it works

```
PDF → pdf.js → words and sentences → voice → player, with highlighting
         ↓            ↑                    → MP3 encoder
   scanned pages → Tesseract
```

- [pdf.js](https://mozilla.github.io/pdf.js/) draws the pages and gives the position of each piece of text.
- [Tesseract](https://github.com/naptha/tesseract.js) recognises pages that are only a picture, several at a time, starting with the one you are looking at.
- The text is put back in reading order: columns, words split across lines, headings, lists and page breaks. Each word keeps its place on the page, which is what makes clicking and highlighting exact.
- [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), an open voice model, speaks one sentence at a time in a background worker. The next sentences are prepared while you listen.

The code is in `src/`: `text` (PDF to sentences), `scan` (text in pictures), `tts` (voices), `player`, `export` (MP3), `storage` and `ui`.

## Run it yourself

You need Node 20.19 or newer in version 20, or 22.12 and later.

```bash
git clone https://github.com/DevinaVin/pdf-narrator.git
cd pdf-narrator
npm install
npm run dev
```

Then open the address it shows.

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run test:e2e` | Browser tests against the built site. Run `npx playwright install chromium` once before |
| `npm run build` | Type-check and build into `dist/` |
| `npm run fixtures` | Make the test PDFs again |

Each push to `main` is tested, built and published to GitHub Pages.

## Planned

- "Explain this line": ask what a sentence means while you listen.
- Turn a video of a notebook into audio.

## License and credit

Copyright © 2026 DevinaVin. PDF Narrator is free software under the [GNU GPL, version 3 or later](LICENSE).

You may use, change and share it. If you share a copy or your own version, you must:

- keep the copyright notice and the credit to DevinaVin, as set out in [NOTICE](NOTICE)
- say what you changed
- share your source code under the same license

Building something with it? Please [open an issue](https://github.com/DevinaVin/pdf-narrator/issues/new) and tell me about it. It isn't a condition, but I'd love to see it.

The published site also contains work by others, under their own licenses:

- [pdf.js](https://github.com/mozilla/pdf.js), [kokoro-js](https://github.com/hexgrad/kokoro), [Transformers.js](https://github.com/huggingface/transformers.js), [tesseract.js](https://github.com/naptha/tesseract.js) and its English data: Apache 2.0
- [phonemizer](https://github.com/xenova/phonemizer.js): Apache 2.0. It contains [eSpeak NG](https://github.com/espeak-ng/espeak-ng), which is under GPL 3.0
- [lamejs](https://github.com/shijinyu/lamejs), based on [LAME](https://lame.sourceforge.io): LGPL 3.0
- [ONNX Runtime](https://github.com/microsoft/onnxruntime) and [React](https://github.com/facebook/react): MIT
- [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/) font: SIL Open Font License 1.1
