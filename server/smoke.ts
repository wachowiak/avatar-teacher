// End-to-end check without a microphone: the voice model speaks a child's answers,
// the speech model transcribes them, and the lesson engine and Claude react.
// Run with: npm run smoke

import { Teacher, teacherLine } from "./claude.ts";
import { newSession, onSpeech, onTap, start, type Directive } from "./lesson.ts";
import { STT_RATE, transcribe } from "./stt.ts";
import { speak } from "./tts.ts";

function resample(samples: Float32Array, from: number, to: number): Float32Array {
  const out = new Float32Array(Math.floor((samples.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const pos = (i * from) / to;
    const a = Math.floor(pos);
    const b = Math.min(a + 1, samples.length - 1);
    out[i] = samples[a] + (samples[b] - samples[a]) * (pos - a);
  }
  return out;
}

async function childSays(text: string): Promise<{ heard: string; ms: number }> {
  const speech = await speak(text);
  const t0 = performance.now();
  const heard = await transcribe(resample(speech.samples, speech.rate, STT_RATE));
  return { heard, ms: Math.round(performance.now() - t0) };
}

async function teacher(d: Directive) {
  const t0 = performance.now();
  const line = await teacherLine(pip, d);
  const t1 = performance.now();
  await speak(line.say);
  const t2 = performance.now();
  console.log(
    `  PIP${line.fallback ? " (fallback)" : ""}: ${line.say}\n       PL: ${line.pl}\n       [${d.screen.phase} ${d.screen.picture ?? "choices"} label=${d.screen.label} stars=${d.screen.stars}] claude=${Math.round(t1 - t0)}ms tts=${Math.round(t2 - t1)}ms`,
  );
}

const pip = new Teacher();
const s = newSession("smoke");
await teacher(start(s));

// Answers a child might give: right ones, one wrong then right, and one that
// stays wrong so the repeat drill runs.
const script: Record<string, string[]> = {
  cat: ["It's a cat"],
  dog: ["bird", "dog"],
  fish: ["I don't know", "banana", "fish", "fish", "fish"],
};

while (s.at < s.steps.length) {
  const step = s.steps[s.at];
  const w = step.word.word;
  if (step.kind === "teach") {
    const { heard, ms } = await childSays(w);
    console.log(`CHILD says "${w}" -> heard "${heard}" (stt ${ms}ms)`);
    await teacher(onSpeech(s, heard));
  } else if (step.kind === "tap") {
    console.log(`CHILD taps ${w}`);
    await teacher(onTap(s, step.word.id));
  } else {
    const answers = script[w] ?? [w];
    const answer = answers.shift() ?? w;
    script[w] = answers;
    const { heard, ms } = await childSays(answer);
    console.log(`CHILD says "${answer}" -> heard "${heard}" (stt ${ms}ms)`);
    await teacher(onSpeech(s, heard));
  }
}
console.log(`\nDone. Stars: ${s.stars}/6. Weak words: ${[...s.weak].join(", ") || "none"}`);
pip.close();
process.exit(0);
