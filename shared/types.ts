// Types shared by the server and the browser.

export type Expression = "neutral" | "happy" | "thinking" | "cheer";

export interface Choice {
  id: string;
  emoji: string;
}

export interface Screen {
  phase: "teach" | "tap" | "check" | "done";
  /** Picture shown in the middle of the screen, if any. */
  picture: string | null;
  /** The English word under the picture (only while a word is being taught or drilled). */
  label: string | null;
  /** Polish meaning of the label. */
  labelPl: string | null;
  /** In the check, a word with no picture is asked for by showing its Polish meaning. */
  promptPl: string | null;
  /** Pictures to tap, in the tapping game. */
  choices: Choice[] | null;
  /** What the child is expected to do next. */
  expect: "speech" | "tap" | "none";
  progress: { done: number; total: number };
  stars: number;
  totalStars: number;
}

export type Reaction = "good" | "retry" | null;

/**
 * A reply from the server arrives in pieces, one JSON object per line, so the
 * page can react before the whole answer is ready:
 * first the verdict, then the teacher's line sentence by sentence, then the summary.
 */
export type StreamEvent =
  | {
      type: "verdict";
      sessionId: string;
      /** What the child was heard saying (empty if nothing, or not a speech turn). */
      heard: string;
      reaction: Reaction;
      expression: Expression;
      /**
       * The screen for the next task. The page shows its star count at once but
       * keeps the old picture until the teacher starts talking about the new task.
       */
      screen: Screen;
    }
  | {
      type: "speech";
      /** One sentence of the teacher's line and its WAV audio, base64. */
      text: string;
      audio: string;
      /** True on the sentence where the teacher turns to the new task: show the new screen now. */
      show: boolean;
    }
  | {
      type: "done";
      /** Polish subtitle for the whole line. */
      pl: string;
      /** Words that needed the repeat drill; reported when the lesson is over. */
      weakWords: string[];
      /** Milliseconds: listening, Claude, and from the request until the first sentence could be played. */
      timings: { stt: number; claude: number; firstAudio: number; total: number; claudeFallback: boolean };
    }
  | { type: "error"; error: string };

/** Short sounds played at once while the full reply is prepared. WAV, base64. */
export interface Clips {
  good: string[];
  retry: string[];
}

// ---- pupils, lessons and results

export interface ChildInfo {
  id: number;
  name: string;
  emoji: string;
  /** False for a child who cannot read yet: no captions, voice and pictures only. */
  reads: boolean;
  /** A pasted word list longer than this is split into several lessons. */
  wordsPerLesson: number;
}

export interface LessonSummary {
  id: number;
  title: string;
  words: number;
  /** The whole lesson has been finished at least once. */
  done: boolean;
  /** Stars in the most recent finished run, if any. */
  lastStars: number | null;
  /** Stars that run could give: the lesson's words plus any weak ones brought in. */
  lastTotal: number | null;
  /** The pupil left this lesson part-way today; starting it carries on from there. */
  inProgress: boolean;
}

export interface ChildHome {
  child: ChildInfo;
  /** The next lesson to do, or null when everything is finished. */
  today: LessonSummary | null;
  /** Finished lessons, newest first, for a recheck. */
  lessons: LessonSummary[];
}

/** A word as the parent enters or confirms it. */
export interface WordDraft {
  word: string;
  pl: string;
  emoji: string | null;
}

export type WordStatus = "new" | "practising" | "learnt" | "weak";

export interface LessonResults {
  id: number;
  title: string;
  createdAt: string;
  words: (WordDraft & { status: WordStatus; rightDays: number; wrong: number })[];
  runs: {
    id: number;
    mode: "full" | "recheck";
    startedAt: string;
    finishedAt: string | null;
    stars: number;
    total: number;
  }[];
}

export interface TranscriptLine {
  who: "child" | "teacher";
  text: string;
  at: string;
}
