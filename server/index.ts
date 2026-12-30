import express from "express";
import { randomUUID } from "node:crypto";
import type { Clips, StreamEvent } from "../shared/types.ts";
import { Teacher, teacherLine } from "./claude.ts";
import * as db from "./db.ts";
import { newSession, onSpeech, onTap, start, tapLabel, type Directive, type Session } from "./lesson.ts";
import { propose } from "./propose.ts";
import { hear } from "./hear.ts";
import { warmStt } from "./stt.ts";
import { speak } from "./tts.ts";

const PORT = Number(process.env.PORT ?? 3001);

interface Live {
  session: Session;
  teacher: Teacher;
  /** The saved record of this run of the lesson. */
  runId: number;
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

/** Splits a line into sentences so the first one can be spoken while the rest is prepared. */
function sentences(line: string): string[] {
  const parts = line.match(/[^.!?]+[.!?]+["')]*\s*|[^.!?]+$/g)?.map((p) => p.trim()).filter(Boolean) ?? [line];
  // Very short pieces ("Wow!", "Fff...") sound choppy alone; join them to the next one.
  const out: string[] = [];
  let carry = "";
  for (const part of parts) {
    const piece = carry ? `${carry} ${part}` : part;
    if (piece.length < 14) carry = piece;
    else {
      out.push(piece);
      carry = "";
    }
  }
  if (carry) out.length ? (out[out.length - 1] += ` ${carry}`) : out.push(carry);
  return out;
}

/**
 * Sends the reply in pieces: the verdict at once (so the page can show the new
 * picture and play "Yes!" or "Hmm" without waiting), then the teacher's line one
 * sentence at a time, then the summary.
 */
async function reply(
  res: express.Response,
  live: Live,
  /** `said` is what goes into the transcript for the child's side of this turn. */
  work: () => Promise<{ d: Directive; heard: string; said: string; sttMs: number }>,
) {
  const began = performance.now();
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-cache");
  const send = (event: StreamEvent) => res.write(JSON.stringify(event) + "\n");
  try {
    live.lastUsed = Date.now();
    const { d, heard, said, sttMs } = await work();
    db.addTranscript(live.runId, "child", said);
    if (d.result) db.addAnswer(live.runId, Number(d.result.wordId), d.result.correct);
    send({
      type: "verdict",
      sessionId: live.session.id,
      heard,
      reaction: d.reaction,
      expression: d.expression,
      screen: d.screen,
    });

    const t0 = performance.now();
    const line = await teacherLine(live.teacher, d);
    const claudeMs = performance.now() - t0;

    // The page switches to the new picture when the first sentence of the new task starts.
    const parts = [
      ...(line.before ? sentences(line.before).map((text) => ({ text, show: false })) : []),
      ...sentences(line.after).map((text, i) => ({ text, show: i === 0 })),
    ];
    const say = parts.map((p) => p.text).join(" ");
    let firstAudio = 0;
    for (const { text, show } of parts) {
      const speech = await speak(text);
      firstAudio ||= performance.now() - began;
      send({ type: "speech", text, audio: speech.wav.toString("base64"), show });
    }

    const timings = {
      stt: Math.round(sttMs),
      claude: Math.round(claudeMs),
      firstAudio: Math.round(firstAudio),
      total: Math.round(performance.now() - began),
      claudeFallback: line.fallback,
    };
    console.log(
      `[turn] heard=${JSON.stringify(heard)} reaction=${d.reaction} say=${JSON.stringify(say)} stt=${timings.stt}ms claude=${timings.claude}ms firstAudio=${timings.firstAudio}ms total=${timings.total}ms`,
    );
    db.addTranscript(live.runId, "teacher", say);
    const over = d.screen.phase === "done";
    if (over) {
      db.finishRun(live.runId, live.session.stars);
      live.teacher.close();
    }
    send({ type: "done", pl: line.pl, weakWords: over ? d.weakWords : [], timings });
  } catch (e) {
    console.error(e);
    send({ type: "error", error: (e as Error).message });
  }
  res.end();
}

function find(req: express.Request, res: express.Response): Live | null {
  const live = sessions.get(String(req.params.id));
  if (!live) res.status(404).json({ error: "Lesson not found. Start again." });
  return live ?? null;
}

// The instant reactions, spoken once at start-up and reused.
const REACTIONS = { good: ["Yes!", "Yay!", "Wow!", "Super!"], retry: ["Hmm.", "Oops!", "Uh-oh."] };
let clips: Promise<Clips> | null = null;
function loadClips(): Promise<Clips> {
  clips ??= (async () => {
    const out: Clips = { good: [], retry: [] };
    for (const kind of ["good", "retry"] as const) {
      for (const text of REACTIONS[kind]) out[kind].push((await speak(text)).wav.toString("base64"));
    }
    return out;
  })();
  return clips;
}

const app = express();
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/clips", async (_req, res, next) => {
  try {
    res.json(await loadClips());
  } catch (e) {
    next(e);
  }
});

app.post("/api/lesson/start", (req, res) => {
  const lesson = db.getLesson(Number(req.body?.lessonId));
  if (!lesson || lesson.words.length === 0) return void res.status(404).json({ error: "This lesson no longer exists." });
  const mode = req.body?.mode === "recheck" ? "recheck" : "full";
  const session = newSession(randomUUID(), lesson, mode);
  const live: Live = {
    session,
    teacher: new Teacher(),
    runId: db.startRun(lesson.id, mode, lesson.words.length),
    lastUsed: Date.now(),
  };
  sessions.set(session.id, live);
  void reply(res, live, async () => ({ d: start(session), heard: "", said: "", sttMs: 0 }));
});

// The child's speech: raw 32-bit float samples, 16 kHz, mono.
app.post(
  "/api/lesson/:id/speech",
  express.raw({ type: "application/octet-stream", limit: "20mb" }),
  (req, res) => {
    const live = find(req, res);
    if (!live) return;
    void reply(res, live, async () => {
      const body = req.body as Buffer;
      const samples = new Float32Array(new Uint8Array(body).buffer, 0, Math.floor(body.length / 4));
      const { heard, ms, by } = await hear(live.session, samples);
      console.log(`[hear] ${JSON.stringify(heard)} by the ${by} model in ${Math.round(ms)} ms`);
      return { d: onSpeech(live.session, heard), heard, said: heard || "[nothing heard]", sttMs: ms };
    });
  },
);

app.post("/api/lesson/:id/tap", (req, res) => {
  const live = find(req, res);
  if (!live) return;
  const choice = String(req.body?.choice ?? "");
  void reply(res, live, async () => {
    const said = tapLabel(live.session, choice);
    return { d: onTap(live.session, choice), heard: "", said, sttMs: 0 };
  });
});

// ---- pupils

app.get("/api/children", (_req, res) => {
  res.json(db.listChildren());
});

app.get("/api/children/:id/home", (req, res) => {
  const home = db.childHome(Number(req.params.id));
  if (!home) return void res.status(404).json({ error: "This pupil no longer exists." });
  res.json(home);
});

// ---- the parent page

app.post("/api/parent/children", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return void res.status(400).json({ error: "Give the pupil a name." });
  const reads = req.body?.reads !== false;
  const perLesson = Math.round(Number(req.body?.wordsPerLesson)) || (reads ? 10 : 6);
  const id = db.addChild({
    name,
    emoji: String(req.body?.emoji ?? "").trim() || "🙂",
    reads,
    wordsPerLesson: Math.min(30, Math.max(2, perLesson)),
  });
  res.json(db.getChild(id));
});

app.delete("/api/parent/children/:id", (req, res) => {
  db.deleteChild(Number(req.params.id));
  res.json({ ok: true });
});

app.post("/api/parent/propose", async (req, res, next) => {
  try {
    res.json(await propose(String(req.body?.text ?? "")));
  } catch (e) {
    next(e);
  }
});

app.post("/api/parent/lessons", (req, res) => {
  const child = db.getChild(Number(req.body?.childId));
  const title = String(req.body?.title ?? "").trim();
  const words = (Array.isArray(req.body?.words) ? req.body.words : [])
    .map((w: Record<string, unknown>) => ({
      word: String(w.word ?? "").trim(),
      pl: String(w.pl ?? "").trim(),
      emoji: String(w.emoji ?? "").trim() || null,
    }))
    .filter((w: { word: string }) => w.word);
  if (!child) return void res.status(400).json({ error: "Choose a pupil." });
  if (!title) return void res.status(400).json({ error: "Give the lesson a title." });
  if (words.length === 0) return void res.status(400).json({ error: "The lesson has no words." });
  res.json({ lessons: db.addLessons(child.id, title, words, child.wordsPerLesson) });
});

app.delete("/api/parent/lessons/:id", (req, res) => {
  db.deleteLesson(Number(req.params.id));
  res.json({ ok: true });
});

app.get("/api/parent/children/:id/results", (req, res) => {
  res.json(db.results(Number(req.params.id)));
});

app.get("/api/parent/runs/:id/transcript", (req, res) => {
  res.json(db.getTranscript(Number(req.params.id)));
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

app.listen(PORT, () => {
  console.log(`Server on http://localhost:${PORT}. Loading the voice and speech models (first run downloads them)...`);
  const t0 = performance.now();
  // Speaking and listening once makes the first real turn as fast as the later ones.
  Promise.all([loadClips(), warmStt()]).then(
    () => console.log(`Models ready after ${Math.round((performance.now() - t0) / 1000)} s.`),
    (e) => console.error("Could not load the models:", e),
  );
});
