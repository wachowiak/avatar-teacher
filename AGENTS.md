# Notes for coding agents

Avatar Teacher is a family web app: a cartoon fox gives children spoken English
lessons, and a parent supplies the words and sees the results. README.md describes
what it does and how to run it. This file holds what is not obvious from the code.

## Commands

- `npm run dev`: server on port 3001 (restarts on file changes) and the page on
  http://localhost:5173. Wait for `Models ready` before testing.
- `npm run typecheck`: run after every change. There is no linter.
- `npm test`: run after every change; it takes about a second. The tests use
  stand-ins for Claude, the voice and the speech models, and a database in memory.
- `npm run smoke`: a whole lesson without a microphone. Takes a minute or two and
  uses the logged-in Claude account, so run it only after changing the lesson
  rules, matching, listening or the teacher prompt.

## Layout

- `server/`: Express API, run with `tsx`. `shared/types.ts` is imported by both
  sides. `src/`: React page built with Vite. Everything is TypeScript with ES
  modules; imports carry the `.ts` or `.tsx` extension.
- Saved data is one SQLite file, `data/avatar-teacher.db`, opened with Node's
  built-in `node:sqlite`. The schema is created in `server/db.ts` with
  `CREATE TABLE IF NOT EXISTS`; there are no migrations, so a changed column needs
  an `ALTER TABLE` there or a deleted file.

## How a lesson turn works

1. The page records the child, resamples to 16 kHz mono and posts raw float samples.
2. `server/hear.ts` transcribes with Moonshine, and with Whisper as a second
   opinion only when the first did not hear the expected word.
3. `server/lesson.ts`, a plain state machine, decides the outcome. It never writes
   the teacher's words: it returns a brief for Claude plus a fallback line.
4. `server/claude.ts` gets the line from a long-lived `claude -p` process, one per
   lesson. Replies come in two parts, the reaction and the new task.
5. `server/index.ts` streams the reply as one JSON object per line: the verdict at
   once, then each sentence with its audio, then a summary. The page plays a short
   reaction sound immediately and switches to the new picture on the sentence
   marked `show`.

After every turn the lesson's state is saved as JSON on its row in `runs`
(`saveState` and `restoreSession` in `server/lesson.ts`). Starting a lesson that
has an unfinished run from the same day restores it instead of opening a new one,
with a new Claude process. A new field in `Session` must be added to both
functions, or a lesson that is carried on loses it.

A full lesson also takes the pupil's weak words from other lessons
(`weakWords` in `server/db.ts`, at most `reviewRoom` of them). Their answers are
saved under the word's own id, so the word's status changes in its own lesson.

## Rules that are easy to break

- **Never store audio.** Only text transcripts are saved. This is a promise to the
  family, not an optimisation.
- **Check the teacher's line in code, not by prompt alone.** `mustSay` and
  `mustNotSay` in `teacherLine` guard against a line that leaves out the word being
  taught or gives away the answer; a failed check uses the fallback line.
- **Matching is deliberately generous.** A young child's single word is often
  transcribed wrongly ("Cut" for cat, "Bert" for bird), so `server/match.ts`
  compares by sound against the words of the lesson. Do not replace it with exact
  text comparison. A false "correct" costs little; a false "wrong" makes a
  7-year-old give up.
- **Never trust what arrives.** Request bodies, ids and the child's transcript are
  checked or cleaned before use; words and transcripts end up inside prompts, so
  they are kept short and free of quotes and line breaks. Errors sent to the
  page never carry internal details.
- **Every loop needs an exit.** Silent turns, wrong repeats and drills all have
  limits in `server/lesson.ts`, so a dead microphone cannot trap a child.
- **The teacher speaks English only.** Polish appears as subtitles and labels.
- **Pupils may be unable to read.** Anything a non-reader must use has to work with
  voice, pictures and big buttons. `ChildInfo.reads` says which kind of pupil it is.
- **Keep one version of `@huggingface/transformers`.** `kokoro-js` pins 3.x; a
  second copy loads a second native image library and the process dies silently.
- **Latency is a feature.** Keep the Claude process long-lived, the voice model on
  `fp32` (the `q8` variant is slower on Apple silicon), and replies streamed.

## Tests

- `server/app.ts` builds the API from the parts passed to `createApp`; `server/index.ts`
  passes the real ones and `test/helpers.ts` passes stand-ins. Keep new slow or
  external work behind that seam so it stays testable.
- A new endpoint needs its input checked in `server/validate.ts`, and a new
  `/api/parent/` endpoint must be added to the list in `test/security.test.ts`
  that proves each one refuses a request without the PIN.
- When a child's answer is matched wrongly in a real lesson, add the transcript
  to `test/match.test.ts` before changing `server/match.ts`.
- The tests do not cover the page itself, real speech, or what Claude writes;
  `npm run smoke` and the headless run below cover those.

## Testing the page without a person

Headless Chrome with `--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required` can run
a lesson end to end. The fake microphone is heard as silence, which still walks
through every phase because of the silent-turn limits.

## Agreed direction

Decided with the owner; ask before departing from it.

- Each child has their own lessons, taken from their school topics. No leaderboard
  between siblings.
- A word is learnt after right answers in the final check on two different days,
  and becomes weak after a later mistake.
- The local models and `claude -p` are for the proof of concept. For a hosted
  version the plan is AssemblyAI for transcription, a cloud voice with mouth-shape
  timing, Postgres, a family login and a PIN on the parent page.
- Out of scope for now: pronunciation scoring, a native mobile app, subjects other
  than English.
