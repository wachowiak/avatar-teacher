import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalize, saidWord, soundKey } from "../server/match.ts";

const ANIMALS = ["cat", "dog", "fish", "bird", "horse", "frog"];

describe("soundKey", () => {
  it("gives words that recognition confuses the same key", () => {
    assert.equal(soundKey("cat"), soundKey("cut"));
    assert.equal(soundKey("dog"), soundKey("duck"));
    assert.equal(soundKey("bird"), soundKey("bert"));
    assert.equal(soundKey("frog"), soundKey("frick"));
    assert.equal(soundKey("fish"), soundKey("vesch"));
  });

  it("keeps different words apart", () => {
    const keys = ANIMALS.map(soundKey);
    assert.equal(new Set(keys).size, keys.length);
  });

  it("copes with empty and odd input", () => {
    assert.equal(soundKey(""), "");
    assert.equal(soundKey("!!!"), "");
    assert.equal(typeof soundKey("żółw"), "string");
  });
});

describe("normalize", () => {
  it("drops punctuation, case and bracketed noise", () => {
    assert.equal(normalize("  It's a CAT. "), "it's a cat");
    assert.equal(normalize("[BLANK_AUDIO] (laughs) dog!"), "dog");
  });
});

describe("saidWord", () => {
  // What the speech models really returned for a 7-year-old in a lesson.
  const mishearings: [string, string][] = [
    ["Cut.", "cat"],
    ["Duck.", "dog"],
    ["BERT", "bird"],
    ["Frick.", "frog"],
    ["Vesch.", "fish"],
    ["Doggy", "dog"],
    ["Birdie.", "bird"],
  ];
  for (const [heard, word] of mishearings) {
    it(`accepts "${heard}" for ${word} in the final check`, () => {
      assert.equal(saidWord(heard, word, "strict", ANIMALS), true);
    });
  }

  it("accepts the word inside a sentence", () => {
    assert.equal(saidWord("It's a cat.", "cat", "strict", ANIMALS), true);
    assert.equal(saidWord("I think it is a horse", "horse", "strict", ANIMALS), true);
  });

  it("accepts a phrase of several words", () => {
    const words = ["school bag", "pencil case", "ruler"];
    assert.equal(saidWord("a school bag", "school bag", "strict", words), true);
    assert.equal(saidWord("pencil case", "school bag", "loose", words), false);
  });

  it("rejects another word of the lesson, however generous the mode", () => {
    for (const target of ANIMALS) {
      for (const other of ANIMALS) {
        if (other === target) continue;
        assert.equal(saidWord(other, target, "loose", ANIMALS), false, `${other} must not pass for ${target}`);
      }
    }
  });

  it("accepts every word of the lesson for itself", () => {
    for (const word of ANIMALS) assert.equal(saidWord(word, word, "strict", ANIMALS), true);
  });

  it("rejects unrelated answers", () => {
    for (const heard of ["I don't know.", "A banana.", "Thank you", "yes", "what"]) {
      assert.equal(saidWord(heard, "fish", "loose", ANIMALS), false, heard);
    }
  });

  it("rejects silence", () => {
    assert.equal(saidWord("", "cat", "loose", ANIMALS), false);
    assert.equal(saidWord("   ", "cat", "loose", ANIMALS), false);
    assert.equal(saidWord("...", "cat", "loose", ANIMALS), false);
  });

  it("is stricter in the check than when repeating", () => {
    assert.equal(saidWord("DUNK", "dog", "loose", ANIMALS), true);
    assert.equal(saidWord("DUNK", "dog", "strict", ANIMALS), false);
    assert.equal(saidWord("House", "horse", "loose", ANIMALS), true);
    assert.equal(saidWord("House", "horse", "strict", ANIMALS), false);
  });

  it("does not hang or throw on very long input", () => {
    const long = "word ".repeat(5000);
    assert.equal(saidWord(long, "cat", "loose", ANIMALS), false);
  });
});
