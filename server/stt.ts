// Understanding the child: Whisper (MIT licence), downloaded once from Hugging Face
// and run on this computer. The browser sends 16 kHz mono samples.

import { pipeline } from "@huggingface/transformers";

const MODEL = process.env.WHISPER_MODEL ?? "Xenova/whisper-small.en";
export const STT_RATE = 16000;

type Heard = { text: string };
type Asr = (samples: Float32Array) => Promise<Heard | Heard[]>;
// The library's own type for `pipeline` is too large for the compiler to check.
const load = pipeline as unknown as (task: string, model: string) => Promise<Asr>;

let model: Promise<Asr> | null = null;

export function loadStt(): Promise<Asr> {
  model ??= load("automatic-speech-recognition", MODEL);
  return model;
}

// Whisper invents these when given silence or noise.
const NOISE = /^(you|thank you|thanks for watching|bye|okay|\.+)?[.!?\s]*$/i;

export async function transcribe(samples: Float32Array): Promise<string> {
  if (samples.length < STT_RATE * 0.25) return "";
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  if (Math.sqrt(sum / samples.length) < 0.004) return ""; // silence

  const asr = await loadStt();
  const out = await asr(samples);
  const text = (Array.isArray(out) ? out[0].text : out.text)
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return NOISE.test(text) ? "" : text;
}
