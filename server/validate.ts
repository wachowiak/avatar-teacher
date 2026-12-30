// Checks on everything that arrives from outside. Each function returns the
// cleaned value or throws BadRequest with a message that is safe to show.
//
// Words and titles end up inside prompts for Claude and are spoken to a child,
// so they are kept short and limited to ordinary characters.

import type { WordDraft } from "../shared/types.ts";

export class BadRequest extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const LIMITS = {
  name: 40,
  title: 100,
  word: 40,
  pl: 60,
  wordsPerList: 60,
  proposeText: 4000,
  choice: 20,
  /** 2 MB of 32-bit samples at 16 kHz is about 30 seconds; a turn is cut off at 8. */
  speechBytes: 2 * 1024 * 1024,
} as const;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Letters, digits, spaces, apostrophes and hyphens: "ice-cream", "don't", "school bag". */
const WORD = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}'’ -]*$/u;

/** A database id from the URL or the body: a positive whole number. */
export function id(value: unknown, what = "id"): number {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^[1-9]\d{0,8}$/.test(text)) throw new BadRequest(`That is not a valid ${what}.`);
  return Number(text);
}

function text(value: unknown, what: string, max: number, required = true): string {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new BadRequest(`${what} must be text.`);
  const clean = value.trim();
  if (CONTROL.test(clean)) throw new BadRequest(`${what} contains characters that are not allowed.`);
  if (required && !clean) throw new BadRequest(`${what} is missing.`);
  if (clean.length > max) throw new BadRequest(`${what} is too long (at most ${max} characters).`);
  return clean;
}

export function isEmoji(value: string): boolean {
  return (
    value.length <= 24 &&
    /^(\p{Extended_Pictographic}|\p{Regional_Indicator})/u.test(value) &&
    [...new Intl.Segmenter().segment(value)].length === 1
  );
}

/** A single emoji, or null when the field is empty. */
function emoji(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !isEmoji(value.trim())) throw new BadRequest(`${what} must be a single emoji.`);
  return value.trim();
}

export function isWord(value: string): boolean {
  return value.length > 0 && value.length <= LIMITS.word && WORD.test(value);
}

export function child(body: unknown) {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = text(b.name, "The name", LIMITS.name);
  if (b.reads !== undefined && typeof b.reads !== "boolean") throw new BadRequest("“Can read” must be yes or no.");
  const reads = b.reads !== false;
  let wordsPerLesson = reads ? 10 : 6;
  if (b.wordsPerLesson !== undefined && b.wordsPerLesson !== null) {
    if (typeof b.wordsPerLesson !== "number" || !Number.isInteger(b.wordsPerLesson) || b.wordsPerLesson < 2 || b.wordsPerLesson > 30) {
      throw new BadRequest("Words per lesson must be a whole number from 2 to 30.");
    }
    wordsPerLesson = b.wordsPerLesson;
  }
  return { name, emoji: emoji(b.emoji, "The picture") ?? "🙂", reads, wordsPerLesson };
}

export function lesson(body: unknown): { childId: number; title: string; words: WordDraft[] } {
  const b = (body ?? {}) as Record<string, unknown>;
  const childId = id(b.childId, "pupil");
  const title = text(b.title, "The title", LIMITS.title);
  if (!Array.isArray(b.words)) throw new BadRequest("The lesson has no words.");
  if (b.words.length > LIMITS.wordsPerList) throw new BadRequest(`A list can hold at most ${LIMITS.wordsPerList} words.`);
  const seen = new Set<string>();
  const words: WordDraft[] = [];
  for (const raw of b.words) {
    if (typeof raw !== "object" || raw === null) throw new BadRequest("A word in the list is not valid.");
    const w = raw as Record<string, unknown>;
    const word = text(w.word, "A word", LIMITS.word, false);
    if (!word) continue; // an empty row in the form
    if (!isWord(word)) throw new BadRequest(`“${word.slice(0, 40)}” can only contain letters, digits, spaces, apostrophes and hyphens.`);
    if (seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push({ word, pl: text(w.pl, `The Polish meaning of “${word}”`, LIMITS.pl, false), emoji: emoji(w.emoji, `The picture for “${word}”`) });
  }
  if (words.length === 0) throw new BadRequest("The lesson has no words.");
  return { childId, title, words };
}

export function proposeText(body: unknown): string {
  const value = (body as Record<string, unknown> | null)?.text;
  if (typeof value !== "string") throw new BadRequest("The word list must be text.");
  if (value.length > LIMITS.proposeText) throw new BadRequest(`The word list is too long (at most ${LIMITS.proposeText} characters).`);
  return value;
}

export function start(body: unknown): { lessonId: number; mode: "full" | "recheck" } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (b.mode !== undefined && b.mode !== "full" && b.mode !== "recheck") throw new BadRequest("That is not a valid kind of lesson.");
  return { lessonId: id(b.lessonId, "lesson"), mode: b.mode === "recheck" ? "recheck" : "full" };
}

export function choice(body: unknown): string {
  const value = (body as Record<string, unknown> | null)?.choice;
  if (typeof value !== "string" || !value || value.length > LIMITS.choice) throw new BadRequest("That is not a valid choice.");
  return value;
}

/** The child's speech: raw 32-bit float samples. */
export function speech(body: unknown): Float32Array {
  if (!Buffer.isBuffer(body)) throw new BadRequest("Send the recording as application/octet-stream.", 415);
  if (body.length === 0 || body.length % 4 !== 0) throw new BadRequest("The recording is not valid.");
  const samples = new Float32Array(new Uint8Array(body).buffer, 0, body.length / 4);
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) throw new BadRequest("The recording is not valid.");
  }
  return samples;
}

/** A session id is a UUID made by the server. */
export function sessionId(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new BadRequest("Lesson not found. Start again.", 404);
  }
  return value;
}
