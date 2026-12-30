// Understanding the child, with two speech models that run on this computer.
// The browser sends 16 kHz mono samples.
//
// - Moonshine (MIT): built for short utterances; a single word takes about 30 ms.
// - Whisper small.en (MIT): more thorough, but about 1.4 s whatever the length.
//
// The quick one listens first. Only when it did not hear the expected word is the
// slow one asked for a second opinion (see hear.ts), so a right answer gets a
// reaction almost at once.

import { pipeline } from "@huggingface/transformers";

const FAST_MODEL = process.env.FAST_STT_MODEL ?? "onnx-community/moonshine-base-ONNX";
const CAREFUL_MODEL = process.env.WHISPER_MODEL ?? "Xenova/whisper-small.en";
export const STT_RATE = 16000;

type Heard = { text: string };
type Asr = (samples: Float32Array) => Promise<Heard | Heard[]>;
// The library's own type for `pipeline` is too large for the compiler to check.
const load = pipeline as unknown as (task: string, model: string) => Promise<Asr>;

const models = new Map<string, Promise<Asr>>();
function model(name: string): Promise<Asr> {
  let m = models.get(name);
  if (!m) models.set(name, (m = load("automatic-speech-recognition", name)));
  return m;
}

/** Loads both models and runs each once, so the first real turn is not slow. */
export async function warmStt(): Promise<void> {
  const quiet = new Float32Array(STT_RATE);
  await Promise.all([FAST_MODEL, CAREFUL_MODEL].filter(Boolean).map(async (name) => (await model(name))(quiet)));
}

// Speech models invent these when given silence or noise.
const NOISE = /^(you|thank you|thanks for watching|bye|okay|\.+)?[.!?\s]*$/i;

/** True when the clip is too short or too quiet to hold speech. */
export function isSilent(samples: Float32Array): boolean {
  if (samples.length < STT_RATE * 0.25) return true;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length) < 0.004;
}

async function run(name: string, samples: Float32Array): Promise<string> {
  const out = await (await model(name))(samples);
  const text = (Array.isArray(out) ? out[0].text : out.text)
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return NOISE.test(text) ? "" : text;
}

export const hasFastModel = Boolean(FAST_MODEL);
export const transcribeFast = (samples: Float32Array) => run(FAST_MODEL, samples);
export const transcribeCareful = (samples: Float32Array) => run(CAREFUL_MODEL, samples);
