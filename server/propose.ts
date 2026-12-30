// Turning the parent's pasted word list into lesson words: Claude proposes the
// Polish meaning and a picture for each, and the parent corrects them before saving.

import type { WordDraft } from "../shared/types.ts";
import { askOnce } from "./claude.ts";
import { isEmoji, isWord, LIMITS } from "./validate.ts";

const MODEL = process.env.PROPOSE_MODEL ?? "sonnet";

const SYSTEM = `You prepare English vocabulary for a Polish schoolchild.
For each English word or phrase you are given, write:
- the most likely Polish meaning in a school textbook (one or two words, lower case);
- one emoji that a child would clearly recognise as a picture of it, or the word none when no emoji shows it without doubt (abstract words, most verbs and adjectives, grammar words).
Never use the same emoji for two entries.

Output exactly one line per entry, in the same order, and nothing else:
english | polish | emoji-or-none`;

/**
 * Reads the pasted text: one entry per line, or separated by commas or semicolons.
 * An entry may already carry its Polish meaning: "cat - kot" or "cat = kot".
 */
export function parseList(text: string): { word: string; pl: string }[] {
  const seen = new Set<string>();
  const out: { word: string; pl: string }[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    const [left, ...right] = raw.split(/\s+[-–—=:]\s+|\t+/);
    const word = left.replace(/^[\s\d.)•*-]+/, "").trim();
    const key = word.toLowerCase();
    // Anything that is not an ordinary word is dropped: the entries go into a prompt.
    if (!isWord(word) || seen.has(key)) continue;
    seen.add(key);
    out.push({ word, pl: right.join(" ").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, LIMITS.pl) });
  }
  return out.slice(0, LIMITS.wordsPerList);
}

export async function propose(text: string): Promise<{ words: WordDraft[]; note: string | null }> {
  const entries = parseList(text);
  if (entries.length === 0) return { words: [], note: null };
  const blank = (): WordDraft[] => entries.map((e) => ({ word: e.word, pl: e.pl, emoji: null }));
  try {
    const reply = await askOnce(SYSTEM, entries.map((e) => e.word).join("\n"), MODEL);
    const lines = reply.split("\n").map((l) => l.split("|").map((c) => c.trim())).filter((c) => c.length >= 3);
    const used = new Set<string>();
    const words = entries.map((e, i): WordDraft => {
      // Match by position, but only trust a line that repeats the same English word.
      const line = lines[i]?.[0].toLowerCase() === e.word.toLowerCase() ? lines[i] : lines.find((l) => l[0].toLowerCase() === e.word.toLowerCase());
      let emoji = line && isEmoji(line[2]) && !used.has(line[2]) ? line[2] : null;
      if (emoji) used.add(emoji);
      return { word: e.word, pl: e.pl || (line?.[1] ?? "").slice(0, LIMITS.pl), emoji };
    });
    return { words, note: null };
  } catch (e) {
    console.warn(`[propose] ${(e as Error).message}`);
    return { words: blank(), note: "Claude could not propose meanings and pictures this time. Fill them in by hand." };
  }
}
