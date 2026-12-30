import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import * as db from "../server/db.ts";
import { ANIMALS, call, events, playLesson, seed, speak, startServer, tap, type TestServer } from "./helpers.ts";

let t: TestServer;
before(async () => {
  t = await startServer();
});
after(() => t.close());

describe("setting up", () => {
  it("answers the health check", async () => {
    assert.deepEqual((await call(t, "GET", "/api/health")).json, { ok: true });
  });

  it("adds a pupil with defaults and lists them", async () => {
    const made = await call(t, "POST", "/api/parent/children", { name: "Jaś", reads: false });
    assert.equal(made.status, 200);
    assert.deepEqual({ ...made.json, id: 0 }, { id: 0, name: "Jaś", emoji: "🙂", reads: false, wordsPerLesson: 6 });
    const list = await call(t, "GET", "/api/children");
    assert.ok(list.json.some((c: { id: number }) => c.id === made.json.id));
  });

  it("proposes words from a pasted list", async () => {
    const out = await call(t, "POST", "/api/parent/propose", { text: "cat\ndog - pies" });
    assert.deepEqual(out.json.words, [
      { word: "cat", pl: "pl", emoji: null },
      { word: "dog", pl: "pies", emoji: null },
    ]);
  });

  it("saves a lesson and offers it as today's lesson", async () => {
    const { childId, lessonId } = await seed(t);
    const home = (await call(t, "GET", `/api/children/${childId}/home`)).json;
    assert.equal(home.child.name, "Ola");
    assert.deepEqual(home.today, { id: lessonId, title: "Animals", words: 3, done: false, lastStars: null, lastTotal: null, inProgress: false });
    assert.deepEqual(home.lessons, []);
  });

  it("splits a list longer than the pupil's limit", async () => {
    const child = (await call(t, "POST", "/api/parent/children", { name: "Split", wordsPerLesson: 2 })).json;
    const words = ["one", "two", "three", "four", "five"].map((word) => ({ word, pl: "", emoji: null }));
    const made = (await call(t, "POST", "/api/parent/lessons", { childId: child.id, title: "Numbers", words })).json;
    assert.equal(made.lessons.length, 3);
    const results = (await call(t, "GET", `/api/parent/children/${child.id}/results`)).json;
    assert.deepEqual(results.map((l: { title: string }) => l.title).sort(), ["Numbers (1/3)", "Numbers (2/3)", "Numbers (3/3)"]);
  });

  it("returns the instant reaction sounds", async () => {
    const clips = (await call(t, "GET", "/api/clips")).json;
    assert.ok(clips.good.length > 0 && clips.retry.length > 0);
  });
});

describe("a lesson over the API", () => {
  it("streams the verdict first, then speech, then the summary", async () => {
    const { lessonId } = await seed(t);
    const reply = await call(t, "POST", "/api/lesson/start", { lessonId, mode: "full" });
    assert.equal(reply.status, 200);
    assert.match(reply.headers.get("content-type") ?? "", /application\/x-ndjson/);
    const list = events(reply);
    assert.equal(list[0].type, "verdict");
    assert.equal(list.at(-1)!.type, "done");
    const speech = list.filter((e) => e.type === "speech");
    assert.ok(speech.length >= 1);
    assert.equal(speech.filter((e) => e.type === "speech" && e.show).length, 1, "exactly one sentence reveals the new task");
    assert.ok(speech.every((e) => e.type === "speech" && e.audio.length > 0));
  });

  it("holds the new picture back until the teacher turns to it", async () => {
    const { lessonId } = await seed(t);
    const first = events(await call(t, "POST", "/api/lesson/start", { lessonId }));
    const id = first[0].type === "verdict" ? first[0].sessionId : "";
    const list = events(await speak(t, id, "cat"));
    const speech = list.filter((e) => e.type === "speech");
    assert.equal(speech[0].type === "speech" && speech[0].show, false, "the praise comes before the new word is shown");
    assert.equal(speech.at(-1)!.type === "speech" && (speech.at(-1) as { show: boolean }).show, true);
    assert.equal(list[0].type === "verdict" && list[0].reaction, "good");
  });

  it("played correctly, saves stars, results and both sides of the transcript", async () => {
    const { childId, lessonId } = await seed(t);
    const { events: list, id } = await playLesson(t, lessonId);
    const done = list.at(-1)!;
    assert.equal(done.type, "done");
    assert.deepEqual(done.type === "done" && done.weakWords, []);
    assert.equal(t.sessions.has(id), false, "a finished lesson is closed");

    const [lesson] = (await call(t, "GET", `/api/parent/children/${childId}/results`)).json;
    assert.equal(lesson.runs.length, 1);
    assert.deepEqual({ mode: lesson.runs[0].mode, stars: lesson.runs[0].stars, total: lesson.runs[0].total }, { mode: "full", stars: 3, total: 3 });
    assert.ok(lesson.runs[0].finishedAt);
    assert.deepEqual(lesson.words.map((w: { status: string }) => w.status), ["practising", "practising", "practising"]);

    const transcript = (await call(t, "GET", `/api/parent/runs/${lesson.runs[0].id}/transcript`)).json;
    const said = transcript.map((l: { who: string; text: string }) => `${l.who}:${l.text}`);
    assert.ok(said.includes("child:cat"));
    assert.ok(said.some((l: string) => l.startsWith("child:[tapped ")));
    assert.ok(said.some((l: string) => l.startsWith("teacher:")));

    const home = (await call(t, "GET", `/api/children/${childId}/home`)).json;
    assert.equal(home.today, null);
    assert.deepEqual(home.lessons.map((l: { id: number; lastStars: number }) => [l.id, l.lastStars]), [[lessonId, 3]]);
  });

  it("played wrongly, marks every word weak and gives no stars", async () => {
    const { childId, lessonId } = await seed(t);
    const { events: list } = await playLesson(t, lessonId, "full", () => "banana");
    const done = list.at(-1)!;
    assert.deepEqual(done.type === "done" && [...done.weakWords].sort(), ["bird", "cat", "dog"]);
    const [lesson] = (await call(t, "GET", `/api/parent/children/${childId}/results`)).json;
    assert.equal(lesson.runs[0].stars, 0);
    assert.deepEqual(lesson.words.map((w: { status: string }) => w.status), ["weak", "weak", "weak"]);
  });

  it("never shows the answer on screen while it is being asked for", async () => {
    const { lessonId } = await seed(t);
    const { events: list } = await playLesson(t, lessonId, "recheck");
    const checks = list.filter((e) => e.type === "verdict" && e.screen.phase === "check");
    assert.ok(checks.length >= 3);
    for (const e of checks) assert.equal(e.type === "verdict" && e.screen.label, null);
  });

  it("a check-only run has no teaching and does not count as doing the lesson", async () => {
    const { childId, lessonId } = await seed(t);
    const { events: list, turns } = await playLesson(t, lessonId, "recheck");
    assert.equal(turns, 3);
    assert.ok(list.every((e) => e.type !== "verdict" || e.screen.phase !== "teach"));
    const home = (await call(t, "GET", `/api/children/${childId}/home`)).json;
    assert.equal(home.today.id, lessonId);
  });

  it("uses the teacher's own words when they pass the checks", async () => {
    const { lessonId } = await seed(t);
    t.teacherReplies.push("EN1: Hello, I am Pip!\nEN2: This is a cat. Can you say cat?\nPL: Cześć!");
    const list = events(await call(t, "POST", "/api/lesson/start", { lessonId }));
    assert.deepEqual(list.flatMap((e) => (e.type === "speech" ? [[e.text, e.show]] : [])), [
      ["Hello, I am Pip!", false],
      ["This is a cat.", true],
      ["Can you say cat?", false],
    ]);
    const done = list.at(-1)!;
    assert.equal(done.type === "done" && done.pl, "Cześć!");
    assert.equal(done.type === "done" && done.timings.claudeFallback, false);
  });

  it("falls back to a plain line when the teacher would give the answer away", async () => {
    const { lessonId } = await seed(t, [ANIMALS[0]]);
    t.teacherReplies.push("EN1: Hi!\nEN2: Is this a cat?\nPL: x");
    const list = events(await call(t, "POST", "/api/lesson/start", { lessonId, mode: "recheck" }));
    const text = list.flatMap((e) => (e.type === "speech" ? [e.text] : [])).join(" ");
    assert.ok(!/cat/i.test(text), text);
    const done = list.at(-1)!;
    assert.equal(done.type === "done" && done.timings.claudeFallback, true);
  });
});

describe("carrying on and practising again", () => {
  const sessionOf = (reply: Awaited<ReturnType<typeof call>>) => {
    const first = events(reply)[0];
    return first.type === "verdict" ? first.sessionId : "";
  };

  it("carries an interrupted lesson on where it stopped, under the same saved run", async () => {
    const { childId, lessonId } = await seed(t);
    const id = sessionOf(await call(t, "POST", "/api/lesson/start", { lessonId }));
    await speak(t, id, "cat");
    await speak(t, id, "dog");
    assert.equal((await call(t, "GET", `/api/children/${childId}/home`)).json.today.inProgress, true);

    const closed = t.closedTeachers;
    const back = await call(t, "POST", "/api/lesson/start", { lessonId });
    const list = events(back);
    const again = sessionOf(back);
    assert.notEqual(again, id);
    assert.equal(t.closedTeachers, closed + 1, "the teacher of the lesson that was left is stopped");
    assert.equal((await speak(t, id, "bird")).status, 404, "the old lesson is closed");
    t.heard.length = 0; // the refused turn was never listened to
    const verdict = list[0];
    assert.deepEqual(verdict.type === "verdict" && [verdict.screen.phase, verdict.screen.label, verdict.screen.progress.done], ["teach", "bird", 2]);
    assert.match(list.flatMap((e) => (e.type === "speech" ? [e.text] : [])).join(" "), /Welcome back/);

    const session = t.sessions.get(again)!.session;
    for (let turns = 0; session.steps[session.at]; turns++) {
      assert.ok(turns < 50);
      const step = session.steps[session.at];
      if (step.kind === "tap") await tap(t, again, step.word.id);
      else await speak(t, again, step.word.word);
    }
    const [lesson] = (await call(t, "GET", `/api/parent/children/${childId}/results`)).json;
    assert.equal(lesson.runs.length, 1, "one run, not two");
    assert.equal(lesson.runs[0].stars, 3);
    const home = (await call(t, "GET", `/api/children/${childId}/home`)).json;
    assert.equal(home.today, null);
    assert.equal(home.lessons[0].inProgress, false);

    // Once finished, starting it again is a new run from the beginning.
    const anew = events(await call(t, "POST", "/api/lesson/start", { lessonId }))[0];
    assert.equal(anew.type === "verdict" && anew.screen.progress.done, 0);
  });

  it("starts afresh when what was saved cannot be used", async () => {
    const { lessonId } = await seed(t);
    const id = sessionOf(await call(t, "POST", "/api/lesson/start", { lessonId }));
    await speak(t, id, "cat");
    db.saveRunState(t.sessions.get(id)!.runId, "{ broken");
    const first = events(await call(t, "POST", "/api/lesson/start", { lessonId }))[0];
    assert.equal(first.type === "verdict" && first.screen.progress.done, 0);
  });

  it("brings a weak word from an earlier lesson into the next one, where it can be put right", async () => {
    const { childId, lessonId: old } = await seed(t);
    await playLesson(t, old, "full", (word) => (word === "dog" ? "banana" : word));
    const fruit = [
      { word: "apple", pl: "jabłko", emoji: "🍎" },
      { word: "pear", pl: "gruszka", emoji: "🍐" },
      { word: "plum", pl: "śliwka", emoji: "🍑" },
    ];
    const next = (await call(t, "POST", "/api/parent/lessons", { childId, title: "Fruit", words: fruit })).json.lessons[0];
    const { events: list } = await playLesson(t, next);
    const first = list[0];
    assert.deepEqual(first.type === "verdict" && [first.screen.label, first.screen.totalStars], ["dog", 4]);

    const results = (await call(t, "GET", `/api/parent/children/${childId}/results`)).json;
    const byId = (id: number) => results.find((l: { id: number }) => l.id === id);
    assert.equal(byId(old).words.find((w: { word: string }) => w.word === "dog").status, "practising", "no longer weak");
    assert.deepEqual({ stars: byId(next).runs[0].stars, total: byId(next).runs[0].total }, { stars: 4, total: 4 });
    const home = (await call(t, "GET", `/api/children/${childId}/home`)).json;
    assert.deepEqual(home.lessons.find((l: { id: number }) => l.id === next), {
      id: next, title: "Fruit", words: 3, done: true, lastStars: 4, lastTotal: 4, inProgress: false,
    });
  });
});

describe("lessons that are gone or busy", () => {
  it("refuses to start a deleted lesson", async () => {
    const { lessonId } = await seed(t);
    await call(t, "DELETE", `/api/parent/lessons/${lessonId}`);
    const reply = await call(t, "POST", "/api/lesson/start", { lessonId });
    assert.equal(reply.status, 404);
    assert.equal(reply.json.error, "This lesson no longer exists.");
  });

  it("refuses turns for a finished or unknown lesson", async () => {
    const { lessonId } = await seed(t);
    const { id } = await playLesson(t, lessonId, "recheck");
    assert.equal((await speak(t, id, "cat")).status, 404);
    assert.equal((await tap(t, id, "1")).status, 404);
    assert.equal((await tap(t, "00000000-0000-4000-8000-000000000000", "1")).status, 404);
  });

  it("refuses a second turn while the first is still being answered", async () => {
    const { lessonId } = await seed(t);
    const first = events(await call(t, "POST", "/api/lesson/start", { lessonId }));
    const id = first[0].type === "verdict" ? first[0].sessionId : "";
    t.hearDelayMs = 100;
    const [a, b] = await Promise.all([speak(t, id, "cat"), speak(t, id, "cat")]);
    t.hearDelayMs = 0;
    t.heard.length = 0;
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    assert.equal(t.sessions.get(id)!.session.at, 1, "the lesson moved on once, not twice");
  });

  it("deleting a pupil removes their lessons and results", async () => {
    const { childId, lessonId } = await seed(t);
    assert.deepEqual((await call(t, "DELETE", `/api/parent/children/${childId}`)).json, { ok: true });
    assert.equal((await call(t, "GET", `/api/children/${childId}/home`)).status, 404);
    assert.equal((await call(t, "POST", "/api/lesson/start", { lessonId })).status, 404);
    assert.deepEqual((await call(t, "GET", `/api/parent/children/${childId}/results`)).json, []);
  });
});
