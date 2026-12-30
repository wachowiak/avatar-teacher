# Avatar Teacher

First slice: Pip the fox teaches five animal words by voice. The child repeats each
word, taps the right picture, then names each picture in a final check.

## Run

```
npm install
npm run dev
```

Open http://localhost:5173 in Chrome and allow the microphone. The first start
downloads the voice and speech models (about 1 GB) into `node_modules`.

## What it uses

- **Teacher's words:** Claude, through the `claude` command line already logged in
  on this computer. No API key.
- **Voice:** Kokoro (Apache 2.0), runs locally.
- **Understanding the child:** two local models. Moonshine (MIT) listens first and
  answers in about 30 ms; Whisper small.en (MIT) gives a second opinion, about
  1.4 s, only when the first did not hear the expected word.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `TEACHER_MODEL` | `haiku` | Claude model for the teacher's lines |
| `TTS_VOICE` | `af_heart` | Kokoro voice, for example `af_bella`, `am_puck`, `bf_emma` |
| `TTS_SPEED` | `0.9` | Speaking speed |
| `FAST_STT_MODEL` | `onnx-community/moonshine-base-ONNX` | Quick speech model; set to an empty value to use only Whisper |
| `WHISPER_MODEL` | `Xenova/whisper-small.en` | Thorough speech model |

## Check without a microphone

`npm run smoke` plays a whole lesson: the voice model speaks a child's answers and
the speech model transcribes them.

## Where things are

- `server/lesson.ts`: lesson rules (tries, hints, the repeat drill, stars)
- `server/words.ts`: the hard-coded word list
- `server/match.ts`: deciding by sound whether the child said the expected word
- `server/claude.ts`, `server/tts.ts`, `server/stt.ts`, `server/hear.ts`: teacher, voice, listening
- `src/`: the page (fox, pictures, talk button)
