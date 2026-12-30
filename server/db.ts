// Everything that is kept between lessons, in one SQLite file on this computer:
// pupils, their lessons and words, each run of a lesson, the outcome of every
// final-check word, and the text of what was said. No audio is ever stored.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildHome, ChildInfo, LessonResults, TranscriptLine, WordStatus } from "../shared/types.ts";
import type { Word } from "./words.ts";

const FILE = process.env.DB_FILE ?? "data/avatar-teacher.db";
if (FILE !== ":memory:") mkdirSync(dirname(FILE), { recursive: true });
const db = new DatabaseSync(FILE);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS children (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL,
    reads INTEGER NOT NULL,            -- 0: voice and pictures only
    words_per_lesson INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lessons (
    id INTEGER PRIMARY KEY,
    child_id INTEGER NOT NULL REFERENCES children(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT 'English',
    batch TEXT NOT NULL,               -- lessons made from one pasted list share a batch
    position INTEGER NOT NULL,         -- order within the batch
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS words (
    id INTEGER PRIMARY KEY,
    lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
    word TEXT NOT NULL,
    pl TEXT NOT NULL,
    emoji TEXT,
    position INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY,
    lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,                -- full | recheck
    started_at TEXT NOT NULL,
    finished_at TEXT,
    stars INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL,
    state TEXT,                        -- an unfinished lesson as JSON, to carry on from
    state_day TEXT                     -- local date the state was saved
  );
  CREATE TABLE IF NOT EXISTS answers (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
    correct INTEGER NOT NULL,
    day TEXT NOT NULL,                 -- local date, YYYY-MM-DD
    at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS transcript (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    who TEXT NOT NULL,                 -- child | teacher
    text TEXT NOT NULL
  );
`);

type Row = Record<string, string | number | null>;
const all = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as Row[];
const one = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as Row | undefined;
const run = (sql: string, ...args: (string | number | null)[]) => Number(db.prepare(sql).run(...args).lastInsertRowid);

// Columns added after the first version; a database made before them gets them here.
{
  const have = new Set(all("PRAGMA table_info(runs)").map((r) => r.name));
  if (!have.has("state")) db.exec("ALTER TABLE runs ADD COLUMN state TEXT");
  if (!have.has("state_day")) db.exec("ALTER TABLE runs ADD COLUMN state_day TEXT");
}

const now = () => new Date().toISOString();
/** The local calendar day, which is what "two different days" means to a family. */
const today = () => new Date().toLocaleDateString("sv");

// ---- pupils

const toChild = (r: Row): ChildInfo => ({
  id: Number(r.id),
  name: String(r.name),
  emoji: String(r.emoji),
  reads: r.reads === 1,
  wordsPerLesson: Number(r.words_per_lesson),
});

export const listChildren = (): ChildInfo[] => all("SELECT * FROM children ORDER BY id").map(toChild);

export function getChild(id: number): ChildInfo | null {
  const r = one("SELECT * FROM children WHERE id = ?", id);
  return r ? toChild(r) : null;
}

export function addChild(c: Omit<ChildInfo, "id">): number {
  return run(
    "INSERT INTO children (name, emoji, reads, words_per_lesson) VALUES (?, ?, ?, ?)",
    c.name, c.emoji, c.reads ? 1 : 0, c.wordsPerLesson,
  );
}

export function deleteChild(id: number) {
  run("DELETE FROM children WHERE id = ?", id);
}

// ---- lessons

/** Saves a word list as one or more lessons of at most `perLesson` words. Returns their ids. */
export function addLessons(childId: number, title: string, words: Omit<Word, "id">[], perLesson: number): number[] {
  const size = Math.max(1, perLesson);
  const parts = Math.ceil(words.length / size);
  // Even parts ("7 + 7" instead of "12 + 2").
  const each = Math.ceil(words.length / parts);
  const batch = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids: number[] = [];
  db.exec("BEGIN");
  try {
    for (let p = 0; p < parts; p++) {
      const id = run(
        "INSERT INTO lessons (child_id, title, batch, position, created_at) VALUES (?, ?, ?, ?, ?)",
        childId, parts > 1 ? `${title} (${p + 1}/${parts})` : title, batch, p, now(),
      );
      words.slice(p * each, (p + 1) * each).forEach((w, i) =>
        run("INSERT INTO words (lesson_id, word, pl, emoji, position) VALUES (?, ?, ?, ?, ?)", id, w.word, w.pl, w.emoji, i),
      );
      ids.push(id);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return ids;
}

export function deleteLesson(id: number) {
  run("DELETE FROM lessons WHERE id = ?", id);
}

export function getLesson(id: number): { id: number; childId: number; title: string; words: Word[] } | null {
  const l = one("SELECT * FROM lessons WHERE id = ?", id);
  if (!l) return null;
  const words = all("SELECT * FROM words WHERE lesson_id = ? ORDER BY position", id).map(
    (w): Word => ({ id: String(w.id), word: String(w.word), pl: String(w.pl), emoji: w.emoji === null ? null : String(w.emoji) }),
  );
  return { id, childId: Number(l.child_id), title: String(l.title), words };
}

/** What a pupil sees after tapping their picture. */
export function childHome(childId: number, day = today()): ChildHome | null {
  const child = getChild(childId);
  if (!child) return null;
  const rows = all(
    `SELECT l.id, l.title, l.batch, l.position, l.created_at,
            (SELECT COUNT(*) FROM words w WHERE w.lesson_id = l.id) AS words,
            (SELECT COUNT(*) FROM runs r WHERE r.lesson_id = l.id AND r.mode = 'full' AND r.finished_at IS NOT NULL) AS done,
            (SELECT r.stars FROM runs r WHERE r.lesson_id = l.id AND r.finished_at IS NOT NULL ORDER BY r.id DESC LIMIT 1) AS last_stars,
            (SELECT r.total FROM runs r WHERE r.lesson_id = l.id AND r.finished_at IS NOT NULL ORDER BY r.id DESC LIMIT 1) AS last_total,
            (SELECT COUNT(*) FROM runs r WHERE r.lesson_id = l.id AND r.mode = 'full' AND r.finished_at IS NULL
                                           AND r.state IS NOT NULL AND r.state_day = ?) AS open
     FROM lessons l WHERE l.child_id = ?
     ORDER BY l.created_at DESC, l.position`,
    day, childId,
  );
  const lessons = rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    words: Number(r.words),
    done: Number(r.done) > 0,
    lastStars: r.last_stars === null ? null : Number(r.last_stars),
    lastTotal: r.last_total === null ? null : Number(r.last_total),
    inProgress: Number(r.open) > 0,
  }));
  // Today's lesson: from the newest list the parent added, the first part not yet finished.
  const open = rows.filter((r) => Number(r.done) === 0);
  const newest = open[0]?.batch;
  const next = open.filter((r) => r.batch === newest).sort((a, b) => Number(a.position) - Number(b.position))[0];
  return {
    child,
    today: next ? (lessons.find((l) => l.id === Number(next.id)) ?? null) : null,
    lessons: lessons.filter((l) => l.done),
  };
}

// ---- runs

export function startRun(lessonId: number, mode: string, total: number): number {
  return run("INSERT INTO runs (lesson_id, mode, started_at, total) VALUES (?, ?, ?, ?)", lessonId, mode, now(), total);
}

export function finishRun(runId: number, stars: number) {
  run("UPDATE runs SET finished_at = ?, stars = ?, state = NULL, state_day = NULL WHERE id = ?", now(), stars, runId);
}

/** Keeps where an unfinished lesson has got to. `day` is only passed by tests. */
export function saveRunState(runId: number, state: string, day = today()) {
  run("UPDATE runs SET state = ?, state_day = ? WHERE id = ? AND finished_at IS NULL", state, day, runId);
}

/**
 * The lesson to carry on with: the newest unfinished run of this lesson that was
 * last touched today. One left since an earlier day is started afresh instead,
 * because the words taught then need teaching again.
 */
export function openRun(lessonId: number, mode: string, day = today()): { runId: number; state: string } | null {
  const r = one(
    `SELECT id, state FROM runs
     WHERE lesson_id = ? AND mode = ? AND finished_at IS NULL AND state IS NOT NULL AND state_day = ?
     ORDER BY id DESC LIMIT 1`,
    lessonId, mode, day,
  );
  return r ? { runId: Number(r.id), state: String(r.state) } : null;
}

/** Whether every one of these words is still in the database. */
export function wordsExist(ids: number[]): boolean {
  return ids.every((id) => one("SELECT 1 AS ok FROM words WHERE id = ?", id) !== undefined);
}

/**
 * The pupil's weak words from lessons other than this one: those whose latest
 * final-check answer was wrong. The one that has waited longest comes first.
 */
export function weakWords(childId: number, exceptLessonId: number): Word[] {
  return all(
    `SELECT w.id, w.word, w.pl, w.emoji
     FROM words w
     JOIN lessons l ON l.id = w.lesson_id
     JOIN answers a ON a.id = (SELECT MAX(id) FROM answers WHERE word_id = w.id)
     WHERE l.child_id = ? AND l.id != ? AND a.correct = 0
     ORDER BY a.id`,
    childId, exceptLessonId,
  ).map((w): Word => ({ id: String(w.id), word: String(w.word), pl: String(w.pl), emoji: w.emoji === null ? null : String(w.emoji) }));
}

/** `day` is only passed by tests, which cannot wait until tomorrow. */
export function addAnswer(runId: number, wordId: number, correct: boolean, day = today()) {
  run("INSERT INTO answers (run_id, word_id, correct, day, at) VALUES (?, ?, ?, ?, ?)", runId, wordId, correct ? 1 : 0, day, now());
}

export function addTranscript(runId: number, who: "child" | "teacher", text: string) {
  if (text) run("INSERT INTO transcript (run_id, at, who, text) VALUES (?, ?, ?, ?)", runId, now(), who, text);
}

export function getTranscript(runId: number): TranscriptLine[] {
  return all("SELECT who, text, at FROM transcript WHERE run_id = ? ORDER BY id", runId).map((r) => ({
    who: r.who as "child" | "teacher",
    text: String(r.text),
    at: String(r.at),
  }));
}

// ---- results

/**
 * weak: the last final-check answer was wrong.
 * learnt: answered right on two different days, and not wrong since.
 * practising: answered right, but only on one day so far.
 */
function status(answers: Row[]): { status: WordStatus; rightDays: number; wrong: number } {
  const wrong = answers.filter((a) => a.correct === 0).length;
  if (answers.length === 0) return { status: "new", rightDays: 0, wrong };
  const lastWrong = answers.map((a) => a.correct).lastIndexOf(0);
  // Only right answers after the most recent mistake count towards "learnt".
  const rightDays = new Set(answers.slice(lastWrong + 1).map((a) => a.day)).size;
  if (lastWrong === answers.length - 1) return { status: "weak", rightDays: 0, wrong };
  return { status: rightDays >= 2 ? "learnt" : "practising", rightDays, wrong };
}

export function results(childId: number): LessonResults[] {
  const lessons = all("SELECT * FROM lessons WHERE child_id = ? ORDER BY created_at DESC, position", childId);
  return lessons.map((l) => {
    const id = Number(l.id);
    const words = all("SELECT * FROM words WHERE lesson_id = ? ORDER BY position", id).map((w) => ({
      word: String(w.word),
      pl: String(w.pl),
      emoji: w.emoji === null ? null : String(w.emoji),
      ...status(all("SELECT correct, day FROM answers WHERE word_id = ? ORDER BY id", Number(w.id))),
    }));
    const runs = all("SELECT * FROM runs WHERE lesson_id = ? ORDER BY id DESC", id).map((r) => ({
      id: Number(r.id),
      mode: r.mode as "full" | "recheck",
      startedAt: String(r.started_at),
      finishedAt: r.finished_at === null ? null : String(r.finished_at),
      stars: Number(r.stars),
      total: Number(r.total),
    }));
    return { id, title: String(l.title), createdAt: String(l.created_at), words, runs };
  });
}
