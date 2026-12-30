import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { teacherLine, type TeacherLike } from "../server/claude.ts";
import { RateLimiter } from "../server/limit.ts";
import { parseList } from "../server/propose.ts";
import { sentences } from "../server/sentences.ts";
import * as v from "../server/validate.ts";

console.warn = () => {};

describe("sentences", () => {
  it("splits a line so the first sentence can be spoken early", () => {
    assert.deepEqual(sentences("Yes, you found the dog! Now tap the bird, please."), ["Yes, you found the dog!", "Now tap the bird, please."]);
  });
  it("joins very short pieces to the next one", () => {
    assert.deepEqual(sentences("Wow! Great job, little friend."), ["Wow! Great job, little friend."]);
    assert.deepEqual(sentences("That was a very good answer. Yes!"), ["That was a very good answer. Yes!"]);
  });
  it("keeps text without punctuation, and loses nothing", () => {
    assert.deepEqual(sentences("What is this"), ["What is this"]);
    const line = "Hi there! I'm Pip, the silly fox. Today we learn about animals... Look, a cat! Say cat";
    assert.equal(sentences(line).join(" "), line);
  });
  it("returns nothing for an empty line", () => {
    assert.deepEqual(sentences(""), []);
    assert.deepEqual(sentences("   "), []);
  });
});

describe("parseList", () => {
  it("reads lines, commas and semicolons", () => {
    assert.deepEqual(parseList("cat\ndog, bird; fish").map((e) => e.word), ["cat", "dog", "bird", "fish"]);
  });
  it("takes a Polish meaning given by the parent", () => {
    assert.deepEqual(parseList("school bag - plecak\ncat = kot\ndog\tpies"), [
      { word: "school bag", pl: "plecak" },
      { word: "cat", pl: "kot" },
      { word: "dog", pl: "pies" },
    ]);
  });
  it("keeps hyphens and apostrophes inside words", () => {
    assert.deepEqual(parseList("ice-cream\ndon't").map((e) => e.word), ["ice-cream", "don't"]);
  });
  it("drops numbering, blanks and repeats", () => {
    assert.deepEqual(parseList("1. cat\n2) dog\n\n- bird\nCat\n").map((e) => e.word), ["cat", "dog", "bird"]);
  });
  it("drops entries that are not ordinary words", () => {
    const words = parseList('cat\n<script>alert(1)</script>\n{"a":1}\nSay "x" now!\ndog').map((e) => e.word);
    assert.deepEqual(words, ["cat", "dog"]);
  });
  it("caps the list", () => {
    const many = Array.from({ length: 200 }, (_, i) => `word${i}`).join("\n");
    assert.equal(parseList(many).length, v.LIMITS.wordsPerList);
  });
  it("copes with an empty list", () => {
    assert.deepEqual(parseList(""), []);
    assert.deepEqual(parseList("\n\n ,; "), []);
  });
});

describe("the teacher's line", () => {
  const teacher = (reply: string | Error): TeacherLike => ({
    ask: async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    },
    close() {},
  });
  const part = (fallback: string) => ({ brief: "…", fallback });
  const twoParts = { before: part("Very good!"), after: part("Look! dog. Can you say dog?"), mustSay: "dog", mustNotSay: null };
  const check = { before: null, after: part("What is this?"), mustSay: null, mustNotSay: "cat" };

  it("reads a reply in two parts", async () => {
    const line = await teacherLine(teacher("EN1: Super!\nEN2: This is a dog. Say dog!\nPL: Super! To jest dog."), twoParts);
    assert.deepEqual(line, { before: "Super!", after: "This is a dog. Say dog!", pl: "Super! To jest dog.", fallback: false });
  });

  it("reads a reply in one part", async () => {
    const line = await teacherLine(teacher("EN: What do you see?\nPL: Co widzisz?"), check);
    assert.equal(line.before, "");
    assert.equal(line.after, "What do you see?");
    assert.equal(line.fallback, false);
  });

  it("strips emoji, quotes and markup from what will be spoken", async () => {
    const line = await teacherLine(teacher('EN: **What** do "you" see? 🦊\nPL: Co?'), check);
    assert.equal(line.after, "What do you see?");
  });

  it("uses the fallback when the reply gives the answer away", async () => {
    for (const reply of ["EN: Is it a cat?\nPL: x", "EN: Look at the CATS!\nPL: x"]) {
      const line = await teacherLine(teacher(reply), check);
      assert.equal(line.fallback, true, reply);
      assert.equal(line.after, "What is this?");
    }
  });

  it("uses the fallback when the reply leaves out the word being taught", async () => {
    const line = await teacherLine(teacher("EN1: Super!\nEN2: Say d-o-g!\nPL: x"), twoParts);
    assert.equal(line.fallback, true);
    assert.equal(line.before, "Very good!");
    assert.equal(line.after, "Look! dog. Can you say dog?");
  });

  it("uses the fallback when Claude fails or answers in another format", async () => {
    for (const reply of [new Error("timeout"), "", "Sure! Here is what Pip says...", "PL: tylko polski"]) {
      const line = await teacherLine(teacher(reply), check);
      assert.equal(line.fallback, true);
      assert.equal(line.after, "What is this?");
    }
  });
});

describe("RateLimiter", () => {
  it("allows up to the limit within the window, then refuses", () => {
    const limit = new RateLimiter(3, 1000);
    assert.deepEqual([1, 2, 3, 4].map(() => limit.allow("a", 0)), [true, true, true, false]);
    assert.equal(limit.blocked("a", 0), true);
    assert.equal(limit.allow("b", 0), true, "another client is not affected");
  });
  it("recovers when the window has passed", () => {
    const limit = new RateLimiter(1, 1000);
    limit.allow("a", 0);
    assert.equal(limit.allow("a", 999), false);
    assert.equal(limit.allow("a", 1001), true);
  });
});

describe("validation", () => {
  it("accepts only positive whole-number ids", () => {
    assert.equal(v.id("12"), 12);
    assert.equal(v.id(7), 7);
    for (const bad of ["0", "-1", "1.5", "1e3", "abc", "", " 1", "1 OR 1=1", "9999999999", null, undefined, {}, [], true, NaN]) {
      assert.throws(() => v.id(bad), v.BadRequest, String(bad));
    }
  });

  it("accepts ordinary words and refuses anything else", () => {
    for (const ok of ["cat", "school bag", "ice-cream", "don't", "T-shirt", "żółw", "7 up"]) assert.equal(v.isWord(ok), true, ok);
    for (const bad of ["", " cat", "cat.", "a\nb", "<b>", 'say "x"', "a;b", "x".repeat(41), "{}", "a/b"]) assert.equal(v.isWord(bad), false, bad);
  });

  it("accepts a single emoji only", () => {
    for (const ok of ["🐱", "☀️", "👨‍👩‍👧", "🇵🇱"]) assert.equal(v.isEmoji(ok), true, ok);
    for (const bad of ["", "cat", "🐱🐶", "🐱 ", "<img>", "a🐱"]) assert.equal(v.isEmoji(bad), false, bad);
  });

  it("fills in defaults for a pupil", () => {
    assert.deepEqual(v.child({ name: "  Ola " }), { name: "Ola", emoji: "🙂", reads: true, wordsPerLesson: 10 });
    assert.deepEqual(v.child({ name: "Jaś", reads: false, emoji: "🦖" }), { name: "Jaś", emoji: "🦖", reads: false, wordsPerLesson: 6 });
  });

  it("checks a recording", () => {
    assert.equal(v.speech(Buffer.from(new Float32Array([0.1, -0.2]).buffer)).length, 2);
    assert.throws(() => v.speech(Buffer.alloc(0)), v.BadRequest);
    assert.throws(() => v.speech(Buffer.alloc(7)), v.BadRequest);
    assert.throws(() => v.speech(Buffer.from(new Float32Array([NaN]).buffer)), v.BadRequest);
    assert.throws(() => v.speech(Buffer.from(new Float32Array([Infinity]).buffer)), v.BadRequest);
    assert.throws(() => v.speech({}), v.BadRequest);
    assert.throws(() => v.speech("AAAA"), v.BadRequest);
  });
});
