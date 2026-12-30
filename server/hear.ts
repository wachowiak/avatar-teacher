// Listening to one answer: quick model first, thorough model as a second opinion.

import { expectsWord, type Session } from "./lesson.ts";
import { hasFastModel, isSilent, transcribeCareful, transcribeFast } from "./stt.ts";

export interface Hearing {
  heard: string;
  ms: number;
  /** Which model's transcript was used. */
  by: "none" | "fast" | "careful";
}

export async function hear(session: Session, samples: Float32Array): Promise<Hearing> {
  const t0 = performance.now();
  const result = (heard: string, by: Hearing["by"]): Hearing => ({ heard, by, ms: performance.now() - t0 });
  if (isSilent(samples)) return result("", "none");

  let fast = "";
  if (hasFastModel) {
    fast = await transcribeFast(samples);
    // The quick model heard the word the lesson is waiting for: no need to wait longer.
    if (expectsWord(session, fast)) return result(fast, "fast");
  }
  const careful = await transcribeCareful(samples);
  if (expectsWord(session, careful)) return result(careful, "careful");
  // Neither heard the expected word. Report the thorough model's version, as it is
  // the more likely to be what the child really said.
  return careful ? result(careful, "careful") : result(fast, fast ? "fast" : "none");
}
