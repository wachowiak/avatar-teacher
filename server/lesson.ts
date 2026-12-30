// The lesson engine: a small state machine that decides what happens next.
// It does not write the teacher's words; it produces a brief for Claude plus a
// plain fallback line used when Claude is slow or unavailable.

import type { Expression, Screen } from "../shared/types.ts";
import { saidWord } from "./match.ts";
import { LESSON, type Word } from "./words.ts";

const TEACH_MAX_TRIES = 3;
const DRILL_GOOD_NEEDED = 3;
const DRILL_MAX_ATTEMPTS = 5;
/** After this many turns in a row with nothing heard, stop asking and carry on. */
const SILENT_MAX = 3;

type Step =
  | { kind: "teach"; word: Word }
  | { kind: "tap"; word: Word; choices: Word[] }
  | { kind: "check"; word: Word };

export interface Session {
  id: string;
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
}

const VOCABULARY = LESSON.words.map((w) => w.word);
const said = (heard: string, word: string, mode: "strict" | "loose") => saidWord(heard, word, mode, VOCABULARY);

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function newSession(id: string): Session {
  const words = LESSON.words;
  const steps: Step[] = [
    ...words.map((word): Step => ({ kind: "teach", word })),
    ...shuffled(words).map((word): Step => {
      const others = shuffled(words.filter((w) => w.id !== word.id)).slice(0, 2);
      return { kind: "tap", word, choices: shuffled([word, ...others]) };
    }),
    ...shuffled(words).map((word): Step => ({ kind: "check", word })),
  ];
  return { id, steps, at: 0, tries: 0, silent: 0, drill: null, weak: new Set(), stars: 0 };
}

function current(s: Session): Step | null {
  return s.steps[s.at] ?? null;
}

function screenFor(s: Session): Screen {
  const step = current(s);
  const base = {
    progress: { done: Math.min(s.at, s.steps.length), total: s.steps.length },
    stars: s.stars,
    totalStars: LESSON.words.length,
  };
  if (!step) {
    return { ...base, phase: "done", picture: "🏆", label: null, labelPl: null, choices: null, expect: "none" };
  }
  if (step.kind === "tap") {
    return {
      ...base,
      phase: "tap",
      picture: null,
      label: null,
      labelPl: null,
      choices: step.choices.map((w) => ({ id: w.id, emoji: w.emoji })),
      expect: "tap",
    };
  }
  // The word is written under the picture while it is taught or drilled, never
  // while the child is being asked to remember it.
  const showLabel = step.kind === "teach" || s.drill !== null;
  return {
    ...base,
    phase: step.kind,
    picture: step.word.emoji,
    label: showLabel ? step.word.word : null,
    labelPl: showLabel ? step.word.pl : null,
    choices: null,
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
      brief: `The lesson is over. The child earned ${s.stars} of ${LESSON.words.length} stars.${weakText} Congratulate them and say goodbye in a funny way.`,
      fallback: `We are done! You got ${s.stars} stars. Great job, see you next time!`,
      mustSay: null,
      mustNotSay: null,
    };
  }
  const w = step.word.word;
  const firstOfKind = !prev || prev.kind !== step.kind;
  if (step.kind === "teach") {
    return {
      brief: `A picture of a ${w} is now on the screen. Tell the child this is a "${w}", saying the word clearly, and ask them to say "${w}".`,
      fallback: `Look! This is a ${w}. Can you say ${w}?`,
      mustSay: w,
      mustNotSay: null,
    };
  }
  if (step.kind === "tap") {
    return {
      brief: `${firstOfKind ? "Announce a tapping game: three pictures are on the screen. " : ""}Ask the child to tap the ${w}.`,
      fallback: `${firstOfKind ? "Now a game! " : ""}Tap the ${w}!`,
      mustSay: w,
      mustNotSay: null,
    };
  }
  return {
    brief: `${firstOfKind ? "Announce the final check: you show a picture and the child says the word. " : ""}A picture is now on the screen. Ask the child what it is. You must NOT say the word "${w}" or give it away.`,
    fallback: `${firstOfKind ? "Now the big check! " : ""}What is this?`,
    mustSay: null,
    mustNotSay: w,
  };
}

function directive(
  s: Session,
  event: Part | null,
  expression: Expression,
  /** When set, the line is fully described by the event and no new question is asked. */
  override?: { mustSay: string | null; mustNotSay: string | null },
): Directive {
  const done = current(s) === null;
  const reaction = !event || event.quiet ? null : expression === "happy" ? "good" : expression === "thinking" ? "retry" : null;
  if (override) {
    return {
      before: null,
      after: event!,
      ...override,
      reaction,
      expression,
      screen: screenFor(s),
      weakWords: [...s.weak],
    };
  }
  const next = ask(s);
  return {
    before: event,
    after: { brief: next.brief, fallback: next.fallback },
    mustSay: next.mustSay,
    mustNotSay: next.mustNotSay,
    expression: done ? "cheer" : expression,
    reaction,
    screen: screenFor(s),
    weakWords: [...s.weak],
  };
}

function goNext(s: Session) {
  s.at += 1;
  s.tries = 0;
  s.silent = 0;
  s.drill = null;
}

export function start(s: Session): Directive {
  return directive(
    s,
    {
      brief: `The lesson is starting. Greet the child warmly, say your name, and say that today you will learn about ${LESSON.title.toLowerCase()}.`,
      fallback: `Hello! I am Pip the fox. Today we learn about ${LESSON.title.toLowerCase()}!`,
      quiet: true,
    },
    "happy",
  );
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
  return said(heard, step.word.word, strict ? "strict" : "loose");
}

export function onSpeech(s: Session, heard: string): Directive {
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
    if (askAgain) return directive(s, NOT_HEARD, "thinking", { mustSay: null, mustNotSay: null });
    if (!heard) {
      goNext(s);
      return directive(s, { brief: "You still could not hear the child. Say that is okay and move on.", fallback: "That is okay, let us go on!", quiet: true }, "neutral");
    }
    if (said(heard, w, "loose")) {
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
      { mustSay: w, mustNotSay: null },
    );
  }

  // The check.
  if (s.drill) {
    s.drill.attempts += 1;
    if (said(heard, w, "loose")) s.drill.good += 1;
    if (s.drill.good >= DRILL_GOOD_NEEDED) {
      goNext(s);
      return directive(s, { brief: `The child repeated "${w}" three times. Praise them warmly.`, fallback: "Super! You said it three times!" }, "happy");
    }
    if (s.drill.attempts >= DRILL_MAX_ATTEMPTS) {
      goNext(s);
      return directive(s, { brief: `The child practised "${w}" many times. Say "good try" warmly; you will practise it again another day.`, fallback: "Good try! We will practise that one again." }, "neutral");
    }
    const left = DRILL_GOOD_NEEDED - s.drill.good;
    const gotIt = heard && said(heard, w, "loose");
    return directive(
      s,
      gotIt
        ? { brief: `Good repeat. Praise in two or three words, then say "${w}" once and ask the child to say it again (${left} more to go).`, fallback: `Good! Again: ${w}!` }
        : { brief: `That repeat was not clear. Say "${w}" slowly and ask the child to repeat it.`, fallback: `Listen: ${w}. Say ${w}!` },
      gotIt ? "happy" : "thinking",
      { mustSay: w, mustNotSay: null },
    );
  }

  if (askAgain) return directive(s, NOT_HEARD, "thinking", { mustSay: null, mustNotSay: w });

  if (said(heard, w, "strict")) {
    s.stars += 1;
    goNext(s);
    return directive(s, { brief: `The child correctly said "${w}" and earned a star. Praise them.`, fallback: `Yes! It is a ${w}! You get a star!` }, "happy");
  }

  s.tries += 1;
  if (s.tries === 1) {
    return directive(
      s,
      {
        brief: `${heard ? `The child answered "${heard}", which is wrong` : "The child did not answer"}; the picture shows a ${w}. Encourage them and give one small hint (the first sound of the word, or what this animal does or sounds like), then ask them to try again. You must NOT say the word "${w}".`,
        fallback: `Not quite. It starts with ${w[0].toUpperCase()}. Try again!`,
      },
      "thinking",
      { mustSay: null, mustNotSay: w },
    );
  }

  s.weak.add(w);
  s.drill = { good: 0, attempts: 0 };
  return directive(
    s,
    {
      brief: `The child could not name the picture. Tell them kindly that it is a "${w}", then ask them to say "${w}" after you. Ask for one repeat only in this turn.`,
      fallback: `It is a ${w}. Say it with me: ${w}!`,
    },
    "thinking",
    { mustSay: w, mustNotSay: null },
  );
}

export function onTap(s: Session, choiceId: string): Directive {
  const step = current(s);
  if (!step || step.kind !== "tap") return directive(s, null, "neutral");
  const w = step.word.word;
  if (choiceId === step.word.id) {
    goNext(s);
    return directive(s, { brief: `The child tapped the ${w} correctly. Praise them in a few words.`, fallback: "Yes, well done!" }, "happy");
  }
  const chosen = step.choices.find((c) => c.id === choiceId)?.word ?? "something else";
  return directive(
    s,
    { brief: `The child tapped the ${chosen}, but you asked for the ${w}. Do not praise the tap. Say kindly that this one is a ${chosen}, and ask them to tap the ${w}.`, fallback: `That is a ${chosen}. Tap the ${w}!` },
    "thinking",
    { mustSay: w, mustNotSay: null },
  );
}
