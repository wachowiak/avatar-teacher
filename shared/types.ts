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
  /** Pictures to tap, in the tapping game. */
  choices: Choice[] | null;
  /** What the child is expected to do next. */
  expect: "speech" | "tap" | "none";
  progress: { done: number; total: number };
  stars: number;
  totalStars: number;
}

export interface Turn {
  sessionId: string;
  /** What the child was heard saying (empty if nothing or not a speech turn). */
  heard: string;
  /** What the teacher says, in English. */
  say: string;
  /** Polish subtitle for what the teacher says. */
  pl: string;
  /** WAV audio of the teacher's line, base64. */
  audio: string;
  expression: Expression;
  screen: Screen;
  /** Words that needed the repeat drill; reported when the lesson is done. */
  weakWords: string[];
  /** Milliseconds spent in each step, for judging the response delay. */
  timings: { stt: number; claude: number; tts: number; claudeFallback: boolean };
}
