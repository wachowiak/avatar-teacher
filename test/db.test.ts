import "./guard.ts";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as db from "../server/db.ts";

const words = (n: number) => Array.from({ length: n }, (_, i) => ({ word: `word${i}`, pl: `pl${i}`, emoji: null }));
const pupil = (reads = true) => db.addChild({ name: "Ola", emoji: "🦊", reads, wordsPerLesson: 6 });
const finish = (lessonId: number, mode = "full", stars = 0) => {
  const run = db.startRun(lessonId, mode, 3);
  db.finishRun(run, stars);
  return run;
};

describe("saving a word list", () => {
  it("keeps a short list as one lesson, in order", () => {
    const child = pupil();
    const [id, ...rest] = db.addLessons(child, "Animals", words(4), 6);
    assert.equal(rest.length, 0);
    const lesson = db.getLesson(id)!;
    assert.equal(lesson.title, "Animals");
    assert.equal(lesson.childId, child);
    assert.deepEqual(lesson.words.map((w) => w.word), ["word0", "word1", "word2", "word3"]);
  });

  it("splits a long list into even parts, losing no word", () => {
    const ids = db.addLessons(pupil(), "Unit 3", words(13), 6);
    const lessons = ids.map((id) => db.getLesson(id)!);
    assert.deepEqual(lessons.map((l) => l.title), ["Unit 3 (1/3)", "Unit 3 (2/3)", "Unit 3 (3/3)"]);
    assert.ok(lessons.every((l) => l.words.length <= 6));
    assert.deepEqual(lessons.flatMap((l) => l.words.map((w) => w.word)), words(13).map((w) => w.word));
  });

  it("returns null for a lesson that does not exist", () => {
    assert.equal(db.getLesson(987654), null);
  });
});

describe("a pupil's page", () => {
  it("offers the parts of a list in order, then says everything is done", () => {
    const child = pupil();
    const [a, b] = db.addLessons(child, "Food", words(8), 6);
    assert.equal(db.childHome(child)!.today!.id, a);
    assert.deepEqual(db.childHome(child)!.lessons, []);
    finish(a, "full", 3);
    const home = db.childHome(child)!;
    assert.equal(home.today!.id, b);
    assert.deepEqual(home.lessons.map((l) => [l.id, l.done, l.lastStars]), [[a, true, 3]]);
    finish(b);
    assert.equal(db.childHome(child)!.today, null);
  });

  it("puts the newest list first", async () => {
    const child = pupil();
    const [old] = db.addLessons(child, "Old", words(2), 6);
    await new Promise((r) => setTimeout(r, 5));
    const [fresh] = db.addLessons(child, "New", words(2), 6);
    assert.equal(db.childHome(child)!.today!.id, fresh);
    finish(fresh);
    assert.equal(db.childHome(child)!.today!.id, old);
  });

  it("does not count an unfinished run or a check-only run as doing the lesson", () => {
    const child = pupil();
    const [id] = db.addLessons(child, "Colours", words(2), 6);
    db.startRun(id, "full", 2); // started, never finished
    finish(id, "recheck", 2);
    assert.equal(db.childHome(child)!.today!.id, id);
  });

  it("is null for a pupil that does not exist", () => {
    assert.equal(db.childHome(987654), null);
  });
});

describe("word status", () => {
  function setup() {
    const child = pupil();
    const [lessonId] = db.addLessons(child, "Status", words(1), 6);
    const wordId = Number(db.getLesson(lessonId)!.words[0].id);
    const run = db.startRun(lessonId, "full", 1);
    const status = () => db.results(child)[0].words[0];
    return { wordId, run, status };
  }

  it("starts as new", () => {
    assert.equal(setup().status().status, "new");
  });

  it("is practising after a right answer, however many on the same day", () => {
    const { wordId, run, status } = setup();
    db.addAnswer(run, wordId, true, "2026-01-05");
    db.addAnswer(run, wordId, true, "2026-01-05");
    assert.equal(status().status, "practising");
    assert.equal(status().rightDays, 1);
  });

  it("is learnt after right answers on two different days", () => {
    const { wordId, run, status } = setup();
    db.addAnswer(run, wordId, true, "2026-01-05");
    db.addAnswer(run, wordId, true, "2026-01-06");
    assert.equal(status().status, "learnt");
  });

  it("becomes weak after a later mistake, and has to be earned again", () => {
    const { wordId, run, status } = setup();
    db.addAnswer(run, wordId, true, "2026-01-05");
    db.addAnswer(run, wordId, true, "2026-01-06");
    db.addAnswer(run, wordId, false, "2026-01-07");
    assert.equal(status().status, "weak");
    assert.equal(status().wrong, 1);
    db.addAnswer(run, wordId, true, "2026-01-08");
    assert.equal(status().status, "practising", "one right day after the mistake is not enough");
    db.addAnswer(run, wordId, true, "2026-01-09");
    assert.equal(status().status, "learnt");
  });
});

describe("deleting", () => {
  it("removes a pupil's lessons, runs, answers and transcripts with the pupil", () => {
    const child = pupil();
    const [lessonId] = db.addLessons(child, "Gone", words(1), 6);
    const run = db.startRun(lessonId, "full", 1);
    db.addAnswer(run, Number(db.getLesson(lessonId)!.words[0].id), true);
    db.addTranscript(run, "teacher", "Hello!");
    assert.equal(db.getTranscript(run).length, 1);
    db.deleteChild(child);
    assert.equal(db.getChild(child), null);
    assert.equal(db.getLesson(lessonId), null);
    assert.deepEqual(db.getTranscript(run), []);
    assert.deepEqual(db.results(child), []);
  });

  it("removes one lesson and leaves the others", () => {
    const child = pupil();
    const [a] = db.addLessons(child, "A", words(1), 6);
    const [b] = db.addLessons(child, "B", words(1), 6);
    db.deleteLesson(a);
    assert.deepEqual(db.results(child).map((l) => l.id), [b]);
  });
});

describe("the transcript", () => {
  it("keeps both sides in order and skips empty lines", () => {
    const [lessonId] = db.addLessons(pupil(), "Talk", words(1), 6);
    const run = db.startRun(lessonId, "full", 1);
    db.addTranscript(run, "teacher", "What is this?");
    db.addTranscript(run, "child", "");
    db.addTranscript(run, "child", "cat");
    assert.deepEqual(db.getTranscript(run).map((l) => [l.who, l.text]), [["teacher", "What is this?"], ["child", "cat"]]);
  });
});

describe("weak words for a later lesson", () => {
  it("are the pupil's words last answered wrongly, longest-waiting first, from other lessons only", () => {
    const child = pupil();
    const [old] = db.addLessons(child, "Old", words(4), 6);
    const [fresh] = db.addLessons(child, "New", words(2), 6);
    const [w0, w1, w2] = db.getLesson(old)!.words.map((w) => Number(w.id));
    const mine = Number(db.getLesson(fresh)!.words[0].id);
    const run = db.startRun(old, "full", 4);
    db.addAnswer(run, w2, false); // wrong, and still wrong
    db.addAnswer(run, w0, false); // wrong, then put right
    db.addAnswer(run, w0, true);
    db.addAnswer(run, w1, true); // right, then wrong
    db.addAnswer(run, w1, false);
    db.addAnswer(db.startRun(fresh, "full", 2), mine, false);
    assert.deepEqual(db.weakWords(child, fresh).map((w) => Number(w.id)), [w2, w1]);
    assert.deepEqual(db.weakWords(child, old).map((w) => Number(w.id)), [mine]);
  });

  it("never come from another pupil", () => {
    const [theirs] = db.addLessons(pupil(), "Theirs", words(1), 6);
    db.addAnswer(db.startRun(theirs, "full", 1), Number(db.getLesson(theirs)!.words[0].id), false);
    const me = pupil();
    const [mine] = db.addLessons(me, "Mine", words(1), 6);
    assert.deepEqual(db.weakWords(me, mine), []);
  });
});

describe("an unfinished lesson", () => {
  it("can be carried on the same day, but not on a later one or once finished", () => {
    const child = pupil();
    const [id] = db.addLessons(child, "Open", words(2), 6);
    const run = db.startRun(id, "full", 2);
    assert.equal(db.openRun(id, "full"), null, "nothing saved yet");
    db.saveRunState(run, "{}", "2026-01-05");
    assert.deepEqual(db.openRun(id, "full", "2026-01-05"), { runId: run, state: "{}" });
    assert.equal(db.openRun(id, "recheck", "2026-01-05"), null);
    assert.equal(db.openRun(id, "full", "2026-01-06"), null);
    assert.equal(db.childHome(child, "2026-01-05")!.today!.inProgress, true);
    assert.equal(db.childHome(child, "2026-01-06")!.today!.inProgress, false);
    db.finishRun(run, 2);
    assert.equal(db.openRun(id, "full", "2026-01-05"), null);
    db.saveRunState(run, "{}", "2026-01-05");
    assert.equal(db.openRun(id, "full", "2026-01-05"), null, "a finished lesson cannot be opened again");
  });

  it("knows whether its words are all still there", () => {
    const [id] = db.addLessons(pupil(), "There", words(2), 6);
    const ids = db.getLesson(id)!.words.map((w) => Number(w.id));
    assert.equal(db.wordsExist(ids), true);
    db.deleteLesson(id);
    assert.equal(db.wordsExist(ids), false);
  });
});
