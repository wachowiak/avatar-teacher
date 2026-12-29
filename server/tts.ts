// The teacher's voice: Kokoro, an open (Apache 2.0) text-to-speech model that is
// downloaded once from Hugging Face and then runs on this computer.

import { KokoroTTS } from "kokoro-js";

const VOICE = process.env.TTS_VOICE ?? "af_heart";
const SPEED = Number(process.env.TTS_SPEED ?? 0.9);
// Measured on an M1 Max: "fp32" speaks a sentence in under a second, "q8" takes over two.
const DTYPE = (process.env.TTS_DTYPE ?? "fp32") as "fp32" | "q8";

let model: Promise<KokoroTTS> | null = null;

export function loadTts(): Promise<KokoroTTS> {
  model ??= KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: DTYPE, device: "cpu" });
  return model;
}

function wav(samples: Float32Array, rate: number): Buffer {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

export interface Speech {
  wav: Buffer;
  samples: Float32Array;
  rate: number;
}

export async function speak(text: string): Promise<Speech> {
  const tts = await loadTts();
  const audio = await tts.generate(text, { voice: VOICE as "af_heart", speed: SPEED });
  const samples = audio.audio as Float32Array;
  return { wav: wav(samples, audio.sampling_rate), samples, rate: audio.sampling_rate };
}
