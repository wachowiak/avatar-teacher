// End-to-end check without a microphone: the voice model speaks a child's answers,
// the speech model transcribes them, and the lesson engine and Claude react.
// Run with: npm run smoke

import { Teacher, teacherLine } from "./claude.ts";
import { newSession, onSpeech, onTap, start, type Directive } from "./lesson.ts";
import { hear } from "./hear.ts";
import { STT_RATE } from "./stt.ts";
import { DEMO_LESSON } from "./words.ts";
import { speak } from "./tts.ts";

const pip = new Teacher();
const s = newSession("smoke", DEMO_LESSON);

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

async function childSays(text: string): Promise<{ heard: string; ms: number; by: string }> {
  const speech = await speak(text);
  const { heard, ms, by } = await hear(s, resample(speech.samples, speech.rate, STT_RATE));
  return { heard, ms: Math.round(ms), by };
}

async function teacher(d: Directive) {
  const t0 = performance.now();
  const line = await teacherLine(pip, d);
  const t1 = performance.now();
  const say = `${line.before} ${line.after ? `>> ${line.after}` : ""}`.trim();
  await speak(`${line.before} ${line.after}`);
  const t2 = performance.now();
  console.log(
    `  PIP${line.fallback ? " (fallback)" : ""}: ${say}\n       PL: ${line.pl}\n       [${d.screen.phase} ${d.screen.picture ?? "choices"} label=${d.screen.label} stars=${d.screen.stars}] claude=${Math.round(t1 - t0)}ms tts=${Math.round(t2 - t1)}ms`,
  );
}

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
    const { heard, ms, by } = await childSays(w);
    console.log(`CHILD says "${w}" -> heard "${heard}" (${by} model, ${ms} ms)`);
    await teacher(onSpeech(s, heard));
  } else if (step.kind === "tap") {
    console.log(`CHILD taps ${w}`);
    await teacher(onTap(s, step.word.id));
  } else {
    const answers = script[w] ?? [w];
    const answer = answers.shift() ?? w;
    script[w] = answers;
    const { heard, ms, by } = await childSays(answer);
    console.log(`CHILD says "${answer}" -> heard "${heard}" (${by} model, ${ms} ms)`);
    await teacher(onSpeech(s, heard));
  }
}
console.log(`\nDone. Stars: ${s.stars}/${s.words.length}. Weak words: ${[...s.weak].join(", ") || "none"}`);
pip.close();
process.exit(0);
