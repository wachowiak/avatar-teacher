import express from "express";
import { randomUUID } from "node:crypto";
import type { Turn } from "../shared/types.ts";
import { Teacher, teacherLine } from "./claude.ts";
import { newSession, onSpeech, onTap, start, type Directive, type Session } from "./lesson.ts";
import { loadStt, transcribe } from "./stt.ts";
import { speak } from "./tts.ts";

const PORT = Number(process.env.PORT ?? 3001);
interface Live {
  session: Session;
  teacher: Teacher;
  lastUsed: number;
}
const sessions = new Map<string, Live>();

// Forget lessons nobody has touched for half an hour, and stop their Claude process.
setInterval(() => {
  for (const [id, live] of sessions) {
    if (Date.now() - live.lastUsed > 30 * 60_000) {
      live.teacher.close();
      sessions.delete(id);
    }
  }
}, 60_000).unref();

async function respond(live: Live, d: Directive, heard: string, sttMs: number): Promise<Turn> {
  const { session, teacher } = live;
  live.lastUsed = Date.now();
  const t0 = performance.now();
  const line = await teacherLine(teacher, d);
  const t1 = performance.now();
  const speech = await speak(line.say);
  const t2 = performance.now();
  const timings = {
    stt: Math.round(sttMs),
    claude: Math.round(t1 - t0),
    tts: Math.round(t2 - t1),
    claudeFallback: line.fallback,
  };
  console.log(
    `[turn] heard=${JSON.stringify(heard)} say=${JSON.stringify(line.say)} stt=${timings.stt}ms claude=${timings.claude}ms tts=${timings.tts}ms`,
  );
  if (d.screen.phase === "done") teacher.close();
  return {
    sessionId: session.id,
    heard,
    say: line.say,
    pl: line.pl,
    audio: speech.wav.toString("base64"),
    expression: d.expression,
    screen: d.screen,
    weakWords: d.screen.phase === "done" ? d.weakWords : [],
    timings,
  };
}

const app = express();
app.use(express.json());

app.get("/api/health", async (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/lesson/start", async (_req, res, next) => {
  try {
    const live: Live = { session: newSession(randomUUID()), teacher: new Teacher(), lastUsed: Date.now() };
    sessions.set(live.session.id, live);
    res.json(await respond(live, start(live.session), "", 0));
  } catch (e) {
    next(e);
  }
});

// The child's speech: raw 32-bit float samples, 16 kHz, mono.
app.post(
  "/api/lesson/:id/speech",
  express.raw({ type: "application/octet-stream", limit: "20mb" }),
  async (req, res, next) => {
    try {
      const live = sessions.get(req.params.id);
      if (!live) return void res.status(404).json({ error: "Lesson not found. Start again." });
      const body = req.body as Buffer;
      const samples = new Float32Array(new Uint8Array(body).buffer, 0, Math.floor(body.length / 4));
      const t0 = performance.now();
      const heard = await transcribe(samples);
      const sttMs = performance.now() - t0;
      res.json(await respond(live, onSpeech(live.session, heard), heard, sttMs));
    } catch (e) {
      next(e);
    }
  },
);

app.post("/api/lesson/:id/tap", async (req, res, next) => {
  try {
    const live = sessions.get(req.params.id);
    if (!live) return void res.status(404).json({ error: "Lesson not found. Start again." });
    res.json(await respond(live, onTap(live.session, String(req.body?.choice ?? "")), "", 0));
  } catch (e) {
    next(e);
  }
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

app.listen(PORT, () => {
  console.log(`Server on http://localhost:${PORT}. Loading the voice and speech models (first run downloads them)...`);
  const t0 = performance.now();
  // Speaking and listening once makes the first real turn as fast as the later ones.
  Promise.all([speak("Hello!"), loadStt().then((asr) => asr(new Float32Array(16000)))]).then(
    () => console.log(`Models ready after ${Math.round((performance.now() - t0) / 1000)} s.`),
    (e) => console.error("Could not load the models:", e),
  );
});
