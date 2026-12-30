// The lesson engine: a small state machine that decides what happens next.
// It does not write the teacher's words; it produces a brief for Claude plus a
// plain fallback line used when Claude is slow or unavailable.

import type { Expression, Screen } from "../shared/types.ts";
import { saidWord } from "./match.ts";
import type { Word } from "./words.ts";

const TEACH_MAX_TRIES = 3;
const DRILL_GOOD_NEEDED = 3;
const DRILL_MAX_ATTEMPTS = 5;
/** After this many turns in a row with nothing heard, stop asking and carry on. */
const SILENT_MAX = 3;

type Step =
  | { kind: "teach"; word: Word }
  | { kind: "tap"; word: Word; choices: Word[] }
  | { kind: "check"; word: Word };

/** full: learn the words, play the tapping game, then the check. recheck: the check only. */
export type Mode = "full" | "recheck";

export interface Session {
  id: string;
  title: string;
  mode: Mode;
  words: Word[];
  steps: Step[];
  at: number;
  tries: number;
  /** Turns in a row on this step where nothing was heard. */
  silent: number;
  drill: { good: number; attempts: number } | null;
  weak: Set<string>;
  stars: number;
}

/** One piece of a teacher line: a brief for Claude and a ready-made fallback. */
interface Part {
  brief: string;
  fallback: string;
  /** No instant "Yes!" or "Hmm" sound for this event. */
  quiet?: boolean;
}

export interface Directive {
  /**
   * What the teacher reacts to (the answer just given), and the new task that
   * follows. Kept apart so the page can keep showing the old picture during the
   * reaction and switch to the new one when the teacher starts on the new task.
   * `before` is null when the whole line is about the task already on screen.
   */
  before: Part | null;
  after: Part;
  /** The line must contain this word (the child has to hear it). */
  mustSay: string | null;
  /** The line must not contain this word (it would give the answer away). */
  mustNotSay: string | null;
  expression: Expression;
  /** A short sound the page plays at once, before the teacher's full line is ready. */
  reaction: "good" | "retry" | null;
  screen: Screen;
  weakWords: string[];
  /** Set on the turn where a word's final check is decided, to be saved. */
  result: { wordId: string; correct: boolean } | null;
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** How many weak words from earlier lessons may join a lesson of this many new words. */
export const reviewRoom = (newWords: number) => Math.min(3, Math.max(1, Math.floor(newWords / 3)));

/**
 * `review` holds weak words from the pupil's earlier lessons. In a full lesson
 * they are gone over again first, then played and checked together with the new
 * words. Ones the lesson already has, and ones beyond the room for them, are left out.
 */
export function newSession(
  id: string,
  lesson: { title: string; words: Word[] },
  mode: Mode = "full",
  review: Word[] = [],
): Session {
  const own = new Set(lesson.words.map((w) => w.word.toLowerCase()));
  const again: Word[] = [];
  if (mode === "full") {
    for (const w of review) {
      if (again.length >= reviewRoom(lesson.words.length)) break;
      if (own.has(w.word.toLowerCase())) continue;
      own.add(w.word.toLowerCase());
      again.push({ ...w, review: true });
    }
  }
  const words = [...again, ...lesson.words];
  const steps: Step[] = [];
  if (mode === "full") {
    steps.push(...words.map((word): Step => ({ kind: "teach", word })));
    // The tapping game needs pictures: the word's own and two different ones to choose from.
    const pictured = words.filter((w, i) => w.emoji && words.findIndex((o) => o.emoji === w.emoji) === i);
    if (pictured.length >= 3) {
      for (const word of shuffled(pictured)) {
        const others = shuffled(pictured.filter((w) => w.id !== word.id)).slice(0, 2);
        steps.push({ kind: "tap", word, choices: shuffled([word, ...others]) });
      }
    }
  }
  steps.push(...shuffled(words).map((word): Step => ({ kind: "check", word })));
  return { id, title: lesson.title, mode, words, steps, at: 0, tries: 0, silent: 0, drill: null, weak: new Set(), stars: 0 };
}

function current(s: Session): Step | null {
  return s.steps[s.at] ?? null;
}

function matches(s: Session, heard: string, word: string, mode: "strict" | "loose"): boolean {
  return saidWord(heard, word, mode, s.words.map((w) => w.word));
}

function screenFor(s: Session): Screen {
  const step = current(s);
  const base = {
    progress: { done: Math.min(s.at, s.steps.length), total: s.steps.length },
    stars: s.stars,
    totalStars: s.words.length,
  };
  const empty = { picture: null, label: null, labelPl: null, promptPl: null, choices: null };
  if (!step) return { ...base, ...empty, phase: "done", picture: "🏆", expect: "none" };
  if (step.kind === "tap") {
    return {
      ...base,
      ...empty,
      phase: "tap",
      choices: step.choices.map((w) => ({ id: w.id, emoji: w.emoji! })),
      expect: "tap",
    };
  }
  // The word is written under the picture while it is taught or drilled, never
  // while the child is being asked to remember it.
  const showLabel = step.kind === "teach" || s.drill !== null;
  return {
    ...base,
    ...empty,
    phase: step.kind,
    picture: step.word.emoji,
    label: showLabel ? step.word.word : null,
    labelPl: showLabel ? step.word.pl : null,
    // A word with no picture is asked for by showing its Polish meaning.
    promptPl: !showLabel && !step.word.emoji ? step.word.pl : null,
    expect: "speech",
  };
}

/** How the teacher introduces the step the session is now on. */
function ask(s: Session): Part & { mustSay: string | null; mustNotSay: string | null } {
  const step = current(s);
  const prev = s.steps[s.at - 1];
  if (!step) {
    const weak = [...s.weak];
    const weakText = weak.length ? ` Words to practise again next time: ${weak.join(", ")}.` : "";
    return {
      brief: `The lesson is over. The child earned ${s.stars} of ${s.words.length} stars.${weakText} Congratulate them and say goodbye in a funny way.`,
      fallback: `We are done! You got ${s.stars} stars. Great job, see you next time!`,
      mustSay: null,
      mustNotSay: null,
    };
  }
  const w = step.word.word;
  const firstOfKind = !prev || prev.kind !== step.kind;
  if (step.kind === "teach") {
    const shown = step.word.emoji ? `A picture for "${w}" is now on the screen` : `The word "${w}" is now written on the screen`;
    if (step.word.review) {
      return {
        brief: `${shown}. It is a word from an earlier lesson that the child found hard. Say you will practise it once more, say "${w}" clearly, and ask the child to say "${w}".`,
        fallback: `Do you remember this one? ${w}. Can you say ${w}?`,
        mustSay: w,
        mustNotSay: null,
      };
    }
    return {
      brief: `${shown}. Present the English word "${w}" in a short natural sentence, saying it clearly, and ask the child to say "${w}".`,
      fallback: `Look! ${w}. Can you say ${w}?`,
      mustSay: w,
      mustNotSay: null,
    };
  }
  if (step.kind === "tap") {
    return {
      brief: `${firstOfKind ? "Announce a tapping game: three pictures are on the screen. " : ""}Ask the child to tap the picture for "${w}".`,
      fallback: `${firstOfKind ? "Now a game! " : ""}Tap: ${w}!`,
      mustSay: w,
      mustNotSay: null,
    };
  }
  const announce = firstOfKind && s.mode === "full" ? "Announce the final check: the child now has to remember the words. " : "";
  if (step.word.emoji) {
    return {
      brief: `${announce}A picture is now on the screen. Ask the child what it is in English. You must NOT say the word "${w}" or give it away.`,
      fallback: `${announce ? "Now the big check! " : ""}What is this?`,
      mustSay: null,
      mustNotSay: w,
    };
  }
  return {
    brief: `${announce}A Polish word is now written on the screen. Ask the child how to say it in English. You must NOT say the word "${w}" or give it away.`,
    fallback: `${announce ? "Now the big check! " : ""}How do you say this in English?`,
    mustSay: null,
    mustNotSay: w,
  };
}

interface Extra {
  /** The line is fully described by the event; no new task is introduced. */
  same?: { mustSay: string | null; mustNotSay: string | null };
  result?: Directive["result"];
}

function directive(s: Session, event: Part | null, expression: Expression, extra: Extra = {}): Directive {
  const done = current(s) === null;
  const reaction: Directive["reaction"] = !event || event.quiet ? null : expression === "happy" ? "good" : expression === "thinking" ? "retry" : null;
  const common = { reaction, screen: screenFor(s), weakWords: [...s.weak], result: extra.result ?? null };
  if (extra.same) return { before: null, after: event!, ...extra.same, expression, ...common };
  const next = ask(s);
  return {
    before: event,
    after: { brief: next.brief, fallback: next.fallback },
    mustSay: next.mustSay,
    mustNotSay: next.mustNotSay,
    expression: done ? "cheer" : expression,
    ...common,
  };
}

function goNext(s: Session) {
  s.at += 1;
  s.tries = 0;
  s.silent = 0;
  s.drill = null;
}

export function start(s: Session): Directive {
  const what =
    s.mode === "recheck"
      ? `say that this is a quick check of the words from "${s.title}"`
      : `say that today's topic is "${s.title}"`;
  return directive(
    s,
    {
      brief: `The lesson is starting. Greet the child warmly, say your name, and ${what}.`,
      fallback: `Hello! I am Pip the fox. Today: ${s.title}!`,
      quiet: true,
    },
    "happy",
  );
}

/**
 * The first line after an interrupted lesson is opened again. The step the child
 * was on is asked afresh; a repeat drill carries on, since its result is already saved.
 */
export function resume(s: Session): Directive {
  const step = current(s);
  s.silent = 0;
  if (step && step.kind !== "tap" && s.drill) {
    const w = step.word.word;
    return directive(
      s,
      {
        brief: `The child is back after a break to carry on with the lesson. Welcome them back in a few words, then say the word "${w}" and ask them to say "${w}" after you.`,
        fallback: `Welcome back! Say it with me: ${w}!`,
        quiet: true,
      },
      "happy",
      { same: { mustSay: w, mustNotSay: null } },
    );
  }
  s.tries = 0;
  s.drill = null;
  return directive(
    s,
    {
      brief: "The child is back after a break to carry on with the lesson. Welcome them back in a few words.",
      fallback: "Welcome back! Let us carry on.",
      quiet: true,
    },
    "happy",
  );
}

// ---- keeping a lesson between visits

const isCount = (n: unknown, max = 1000): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;

/** The lesson as text, saved after every turn so that it can be carried on later. */
export function saveState(s: Session): string {
  return JSON.stringify({
    v: 1,
    title: s.title,
    mode: s.mode,
    words: s.words,
    steps: s.steps.map((x) => ({ kind: x.kind, word: x.word.id, choices: x.kind === "tap" ? x.choices.map((c) => c.id) : undefined })),
    at: s.at,
    tries: s.tries,
    silent: s.silent,
    drill: s.drill,
    weak: [...s.weak],
    stars: s.stars,
  });
}

/** The saved lesson under a new id, or null when the text is not a lesson that can be carried on. */
export function restoreSession(id: string, saved: string): Session | null {
  try {
    const o = JSON.parse(saved);
    if (o?.v !== 1 || typeof o.title !== "string" || (o.mode !== "full" && o.mode !== "recheck")) return null;
    if (!Array.isArray(o.words) || o.words.length === 0 || !Array.isArray(o.steps) || !Array.isArray(o.weak)) return null;
    const words: Word[] = [];
    for (const w of o.words) {
      if (typeof w?.id !== "string" || typeof w.word !== "string" || !w.word || typeof w.pl !== "string") return null;
      if (w.emoji !== null && typeof w.emoji !== "string") return null;
      words.push({ id: w.id, word: w.word, pl: w.pl, emoji: w.emoji, ...(w.review === true ? { review: true } : {}) });
    }
    const byId = new Map(words.map((w) => [w.id, w]));
    const steps: Step[] = [];
    for (const x of o.steps) {
      const word = byId.get(x?.word);
      if (!word) return null;
      if (x.kind === "teach" || x.kind === "check") steps.push({ kind: x.kind, word });
      else if (x.kind === "tap" && Array.isArray(x.choices)) {
        const choices: Word[] = x.choices.map((c: unknown) => byId.get(c as string));
        if (!word.emoji || choices.some((c) => !c?.emoji) || !choices.includes(word)) return null;
        steps.push({ kind: "tap", word, choices });
      } else return null;
    }
    // Only a lesson that still has something left to do can be carried on.
    if (!isCount(o.at) || o.at >= steps.length || !isCount(o.tries) || !isCount(o.silent) || !isCount(o.stars, words.length)) return null;
    const drill = o.drill === null ? null : { good: o.drill?.good, attempts: o.drill?.attempts };
    if (drill && (!isCount(drill.good) || !isCount(drill.attempts) || steps[o.at].kind !== "check")) return null;
    const weak = new Set<string>(o.weak.filter((w: unknown) => typeof w === "string"));
    return { id, title: o.title, mode: o.mode, words, steps, at: o.at, tries: o.tries, silent: o.silent, drill, weak, stars: o.stars };
  } catch {
    return null;
  }
}

const NOT_HEARD: Part = {
  brief: "You could not hear the child at all. Kindly ask them to tap the big button and speak up.",
  fallback: "I could not hear you. Tap the button and say it again!",
  quiet: true,
};

/** Would this transcript be taken as the word the lesson is waiting for right now? */
export function expectsWord(s: Session, heard: string): boolean {
  const step = current(s);
  if (!step || step.kind === "tap" || !heard) return false;
  const strict = step.kind === "check" && !s.drill;
  return matches(s, heard, step.word.word, strict ? "strict" : "loose");
}

/** A transcript is quoted inside the brief for Claude, so it is kept short and plain. */
export function plain(heard: string): string {
  return heard.replace(/["“”\r\n\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export function onSpeech(s: Session, said: string): Directive {
  const heard = plain(said);
  const step = current(s);
  if (!step) return directive(s, null, "cheer");
  const w = step.word.word;

  if (step.kind === "tap") {
    return directive(s, { brief: "The child spoke, but this is a tapping game.", fallback: "This time, use your finger!" }, "neutral");
  }

  // Nothing heard: ask again, but not forever (the microphone may be off or too quiet).
  s.silent = heard ? 0 : s.silent + 1;
  const askAgain = !heard && s.silent < SILENT_MAX;

  if (step.kind === "teach") {
    if (askAgain) return directive(s, NOT_HEARD, "thinking", { same: { mustSay: null, mustNotSay: null } });
    if (!heard) {
      goNext(s);
      return directive(s, { brief: "You still could not hear the child. Say that is okay and move on.", fallback: "That is okay, let us go on!", quiet: true }, "neutral");
    }
    if (matches(s, heard, w, "loose")) {
      goNext(s);
      return directive(s, { brief: `The child repeated "${w}" well. Praise them in a few words.`, fallback: "Very good!" }, "happy");
    }
    s.tries += 1;
    if (s.tries >= TEACH_MAX_TRIES) {
      goNext(s);
      return directive(s, { brief: `The child tried to say "${w}" several times. Say "good try" warmly and move on.`, fallback: "Good try!" }, "neutral");
    }
    return directive(
      s,
      { brief: `You heard "${heard}" instead of "${w}". Say "${w}" again slowly and clearly and ask the child to repeat it.`, fallback: `Listen: ${w}. Say ${w}!` },
      "thinking",
      { same: { mustSay: w, mustNotSay: null } },
    );
  }

  // The check.
  if (s.drill) {
    s.drill.attempts += 1;
    const gotIt = matches(s, heard, w, "loose");
    if (gotIt) s.drill.good += 1;
    if (s.drill.good >= DRILL_GOOD_NEEDED) {
      goNext(s);
      return directive(s, { brief: `The child repeated "${w}" three times. Praise them warmly.`, fallback: "Super! You said it three times!" }, "happy");
    }
    if (s.drill.attempts >= DRILL_MAX_ATTEMPTS) {
      goNext(s);
      return directive(s, { brief: `The child practised "${w}" many times. Say "good try" warmly; you will practise it again another day.`, fallback: "Good try! We will practise that one again." }, "neutral");
    }
    const left = DRILL_GOOD_NEEDED - s.drill.good;
    return directive(
      s,
      gotIt
        ? { brief: `Good repeat. Praise in two or three words, then say "${w}" once and ask the child to say it again (${left} more to go).`, fallback: `Good! Again: ${w}!` }
        : { brief: `That repeat was not clear. Say "${w}" slowly and ask the child to repeat it.`, fallback: `Listen: ${w}. Say ${w}!` },
      gotIt ? "happy" : "thinking",
      { same: { mustSay: w, mustNotSay: null } },
    );
  }

  if (askAgain) return directive(s, NOT_HEARD, "thinking", { same: { mustSay: null, mustNotSay: w } });

  if (matches(s, heard, w, "strict")) {
    s.stars += 1;
    goNext(s);
    return directive(
      s,
      { brief: `The child correctly said "${w}" and earned a star. Praise them.`, fallback: `Yes! ${w}! You get a star!` },
      "happy",
      { result: { wordId: step.word.id, correct: true } },
    );
  }

  s.tries += 1;
  if (s.tries === 1) {
    return directive(
      s,
      {
        brief: `${heard ? `The child answered "${heard}", which is wrong` : "The child did not answer"}; the right answer is "${w}". Encourage them and give one small hint (the first sound of the word, or a simple clue about what it means), then ask them to try again. You must NOT say the word "${w}".`,
        fallback: `Not quite. It starts with ${w[0].toUpperCase()}. Try again!`,
      },
      "thinking",
      { same: { mustSay: null, mustNotSay: w } },
    );
  }

  s.weak.add(w);
  s.drill = { good: 0, attempts: 0 };
  return directive(
    s,
    {
      brief: `The child could not give the answer. Tell them kindly that the word is "${w}", then ask them to say "${w}" after you. Ask for one repeat only in this turn.`,
      fallback: `It is: ${w}. Say it with me: ${w}!`,
    },
    "thinking",
    { same: { mustSay: w, mustNotSay: null }, result: { wordId: step.word.id, correct: false } },
  );
}

export function onTap(s: Session, choiceId: string): Directive {
  const step = current(s);
  if (!step || step.kind !== "tap") return directive(s, null, "neutral");
  const w = step.word.word;
  if (choiceId === step.word.id) {
    goNext(s);
    return directive(s, { brief: `The child tapped the right picture, "${w}". Praise them in a few words.`, fallback: "Yes, well done!" }, "happy");
  }
  const chosen = step.choices.find((c) => c.id === choiceId)?.word ?? "something else";
  return directive(
    s,
    { brief: `The child tapped the picture for "${chosen}", but you asked for "${w}". Do not praise the tap. Say kindly that this one is "${chosen}", and ask them to tap "${w}".`, fallback: `That one is ${chosen}. Tap: ${w}!` },
    "thinking",
    { same: { mustSay: w, mustNotSay: null } },
  );
}

/** What the child tapped, in words, for the transcript. */
export function tapLabel(s: Session, choiceId: string): string {
  const step = current(s);
  const word = step?.kind === "tap" ? step.choices.find((c) => c.id === choiceId)?.word : undefined;
  return `[tapped ${word ?? "a picture"}]`;
}
