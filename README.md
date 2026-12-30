# Avatar Teacher

A cartoon teacher that gives children spoken English lessons. Pip the fox says a
word, the child repeats it, taps the right picture, and then names each picture in
a final check. A parent supplies the words, usually the current school topic, and
sees what each child has learnt.

It is a family project and an early proof of concept: everything runs on one
computer, and the speech models run locally.

## How it works

- **Pupils** tap their own picture, then "Today's lesson". Finished lessons can be
  checked again. A child who cannot read yet gets voice and pictures only.
- **Parents** open the "For parents" link (http://localhost:5173/#/parent) to add
  pupils, paste a word list for a lesson, and see results and transcripts. Claude
  proposes the Polish meaning and a picture for each word; the parent corrects
  them before saving.
- **In a lesson** a wrong answer gets a hint and a second try. After that the
  teacher says the word and the child repeats it three times. A word counts as
  learnt after right answers on two different days.
- **Weak words come back.** A word the child got wrong in a final check is added
  to their next new lesson, one to three at a time, until it is answered right.
- **A lesson that was left can be carried on.** The same day, "Carry on" opens it
  where it stopped. From the next day it starts again from the beginning.

## Requirements

- Node.js 24 or newer (the app uses the built-in `node:sqlite`).
- The [Claude Code](https://claude.com/claude-code) command line, installed and
  logged in. The teacher's lines come from `claude -p`; no API key is used.
- Chrome, with a microphone.
- About 2 GB of disk for the speech and voice models.

## Run

```
npm install
npm run dev
```

Open http://localhost:5173 in Chrome and allow the microphone. The first start
downloads the voice and speech models into `node_modules`. Wait for the line
`Models ready` in the terminal.

Browsers only allow the microphone on `localhost` or a secure (https) address, so
use the computer the server runs on.

## What it uses

- **Teacher's words:** Claude, through the `claude` command line already logged in
  on this computer.
- **Voice:** Kokoro (Apache 2.0), runs locally.
- **Understanding the child:** two local models. Moonshine (MIT) listens first and
  answers in about 30 ms; Whisper small.en (MIT) gives a second opinion, about
  1.4 s, only when the first did not hear the expected word.
- **Storage:** one SQLite file.

## What is saved

Pupils, lessons, the outcome of every final-check word, and the text of what was
said are kept in `data/avatar-teacher.db`. No audio is stored. Delete the file to
start afresh.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `TEACHER_MODEL` | `haiku` | Claude model for the teacher's lines |
| `PROPOSE_MODEL` | `sonnet` | Claude model that proposes meanings and pictures |
| `DB_FILE` | `data/avatar-teacher.db` | Where results are saved |
| `TTS_VOICE` | `af_heart` | Kokoro voice, for example `af_bella`, `am_puck`, `bf_emma` |
| `TTS_SPEED` | `0.9` | Speaking speed |
| `FAST_STT_MODEL` | `onnx-community/moonshine-base-ONNX` | Quick speech model; set to an empty value to use only Whisper |
| `WHISPER_MODEL` | `Xenova/whisper-small.en` | Thorough speech model |
| `PORT` | `3001` | Port of the server behind the page |
| `HOST` | `127.0.0.1` | Address the server listens on. The default lets only this computer reach it |
| `PARENT_PIN` | empty | When set, the parent page asks for this PIN. When empty, the parent page is open |
| `ALLOWED_HOSTS` | empty | Other names the app may be opened under, separated by commas, besides `localhost` |

## Checks

- `npm run typecheck` checks the types of the server and the page.
- `npm test` runs the tests in `test/` in about a second. They need no models,
  microphone or Claude account, and they use a database in memory, never the
  saved one. `npm run check` runs the types and the tests together.

  | File | What it guards |
  |---|---|
  | `test/match.test.ts` | Words a child says are still recognised, and other words are not |
  | `test/lesson.test.ts` | Lesson rules: tries, hints, the drill, stars, weak words, carrying on, and that every lesson ends |
  | `test/units.test.ts` | The checks on the teacher's line, the word-list reader, input checks |
  | `test/db.test.ts` | Saved lessons, today's lesson, when a word counts as learnt or weak |
  | `test/api.test.ts` | Whole lessons over the API, and what is saved afterwards |
  | `test/security.test.ts` | The PIN, malformed and oversized requests, injection, forged requests, floods |
- `npm run smoke` plays a whole lesson without a microphone: the voice model speaks
  a child's answers and the speech model transcribes them. It takes a minute or
  two and uses the logged-in Claude account.

## Where things are

| Path | What it holds |
|---|---|
| `server/index.ts` | Starts the server with Claude, the voice and the speech models |
| `server/app.ts` | The HTTP API; replies to a lesson turn are streamed in pieces |
| `server/validate.ts`, `server/limit.ts` | Checks on what requests contain, and limits on how many arrive |
| `server/lesson.ts` | Lesson rules: tries, hints, the repeat drill, stars |
| `server/match.ts` | Deciding by sound whether the child said the expected word |
| `server/hear.ts`, `server/stt.ts` | Listening with the two speech models |
| `server/claude.ts` | The teacher's lines, through `claude -p` |
| `server/tts.ts` | The voice |
| `server/propose.ts` | Polish meanings and pictures proposed for a pasted word list |
| `server/db.ts` | The database |
| `shared/types.ts` | Types used by both the server and the page |
| `src/Lesson.tsx` | The lesson screen |
| `src/Home.tsx` | The pupil picker and each pupil's page |
| `src/Parent.tsx` | The parent page |
| `src/Avatar.tsx` | The fox |

## Not built yet

Grammar lessons, quizzes and writing for older children, editing a saved lesson,
a family login, and hosting so that it works on a tablet or phone.

## Licence

[MIT](LICENSE). The speech and voice models are downloaded at first start and keep
their own licences, named above.

The agent skills in `.claude/skills/` are by Matt Pocock, copied from
[mattpocock/skills](https://github.com/mattpocock/skills) under its MIT licence;
see [.claude/skills/THIRD-PARTY-NOTICES.md](.claude/skills/THIRD-PARTY-NOTICES.md).
