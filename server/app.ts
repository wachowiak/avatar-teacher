// The HTTP API. The slow, external parts (Claude, the voice, the speech models)
// are passed in, so the tests can run the real API with stand-ins.

import express from "express";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { Clips, StreamEvent, WordDraft } from "../shared/types.ts";
import { teacherLine, type TeacherLike } from "./claude.ts";
import * as db from "./db.ts";
import type { Hearing } from "./hear.ts";
import { newSession, onSpeech, onTap, restoreSession, resume, saveState, start, tapLabel, type Directive, type Session } from "./lesson.ts";
import { RateLimiter } from "./limit.ts";
import { sentences } from "./sentences.ts";
import * as v from "./validate.ts";

export interface Deps {
  newTeacher(): TeacherLike;
  speak(text: string): Promise<{ wav: Buffer }>;
  hear(session: Session, samples: Float32Array): Promise<Hearing>;
  propose(text: string): Promise<{ words: WordDraft[]; note: string | null }>;
  clips(): Promise<Clips>;
}

export interface Options {
  /** When set, the parent page's API needs this PIN. When empty, it is open. */
  parentPin?: string;
  /** Host names the app may be reached under, besides localhost. */
  allowedHosts?: string[];
  /** Lessons that may be open at once; the least recently used is closed beyond that. */
  maxSessions?: number;
  /** Requests per minute, per client address. */
  rate?: { all?: number; costly?: number; wrongPins?: number };
  log?: (line: string) => void;
}

interface Live {
  session: Session;
  teacher: TeacherLike;
  /** The saved record of this run of the lesson. */
  runId: number;
  lastUsed: number;
  /** A turn is being answered; a second one at the same time is refused. */
  busy: boolean;
}

const sha = (text: string) => createHash("sha256").update(text).digest();

export function createApp(deps: Deps, options: Options = {}) {
  const log = options.log ?? console.log;
  const sessions = new Map<string, Live>();
  const maxSessions = options.maxSessions ?? 30;
  const limits = {
    all: new RateLimiter(options.rate?.all ?? 600, 60_000),
    costly: new RateLimiter(options.rate?.costly ?? 30, 60_000),
    wrongPins: new RateLimiter(options.rate?.wrongPins ?? 5, 60_000),
  };
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", ...(options.allowedHosts ?? [])].map((h) => h.toLowerCase()));
  const hostOf = (value: string) => value.toLowerCase().replace(/:\d+$/, "");

  function drop(id: string) {
    sessions.get(id)?.teacher.close();
    sessions.delete(id);
  }

  // Forget lessons nobody has touched for half an hour, and stop their Claude process.
  setInterval(() => {
    for (const [id, live] of sessions) if (Date.now() - live.lastUsed > 30 * 60_000) drop(id);
  }, 60_000).unref();

  /**
   * Sends the reply in pieces: the verdict at once (so the page can react without
   * waiting), then the teacher's line one sentence at a time, then the summary.
   */
  async function reply(
    res: express.Response,
    live: Live,
    /** `said` is what goes into the transcript for the child's side of this turn. */
    work: () => Promise<{ d: Directive; heard: string; said: string; sttMs: number }>,
  ) {
    if (live.busy) return void res.status(409).json({ error: "Pip is still answering. Wait a moment." });
    live.busy = true;
    const began = performance.now();
    res.setHeader("Content-Type", "application/x-ndjson");
    const send = (event: StreamEvent) => res.write(JSON.stringify(event) + "\n");
    try {
      live.lastUsed = Date.now();
      const { d, heard, said, sttMs } = await work();
      // The lesson was opened again elsewhere while this turn was being heard: that one carries on, not this.
      if (sessions.get(live.session.id) !== live) throw new Error("the lesson was reopened during a turn");
      // Saved at once, so a lesson that is left or cut off from here on carries on at the right place.
      if (d.screen.phase !== "done") db.saveRunState(live.runId, saveState(live.session));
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
        const speech = await deps.speak(text);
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
      log(
        `[turn] heard=${JSON.stringify(heard)} reaction=${d.reaction} say=${JSON.stringify(say)} stt=${timings.stt}ms claude=${timings.claude}ms firstAudio=${timings.firstAudio}ms total=${timings.total}ms`,
      );
      db.addTranscript(live.runId, "teacher", say);
      const over = d.screen.phase === "done";
      send({ type: "done", pl: line.pl, weakWords: over ? d.weakWords : [], timings });
      if (over) {
        db.finishRun(live.runId, live.session.stars);
        drop(live.session.id);
      }
    } catch (e) {
      console.error(e);
      send({ type: "error", error: "Something went wrong. Try again." });
    }
    live.busy = false;
    res.end();
  }

  /** Wraps a handler so a thrown error reaches the error handler below. */
  const handle =
    (fn: (req: express.Request, res: express.Response) => unknown): express.RequestHandler =>
    async (req, res, next) => {
      try {
        await fn(req, res);
      } catch (e) {
        next(e);
      }
    };

  function find(req: express.Request): Live {
    const live = sessions.get(v.sessionId(req.params.id));
    if (!live) throw new v.BadRequest("Lesson not found. Start again.", 404);
    return live;
  }

  const costly: express.RequestHandler = (req, res, next) => {
    if (limits.costly.allow(req.ip ?? "")) return next();
    res.status(429).json({ error: "Too many requests. Wait a minute." });
  };

  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");

    // A web page elsewhere must not be able to reach this API through the
    // visitor's browser: neither by pointing its own name at this computer
    // (DNS rebinding, caught by the Host check) nor by a cross-site request
    // (caught by the Origin check).
    if (!hosts.has(hostOf(req.headers.host ?? ""))) return void res.status(403).json({ error: "This address is not allowed." });
    const origin = req.headers.origin;
    if (origin) {
      let ok = false;
      try {
        ok = hosts.has(new URL(origin).hostname.toLowerCase());
      } catch {
        ok = false;
      }
      if (!ok) return void res.status(403).json({ error: "This origin is not allowed." });
    }
    if (!limits.all.allow(req.ip ?? "")) return void res.status(429).json({ error: "Too many requests. Wait a minute." });
    next();
  });

  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/clips", handle(async (_req, res) => res.json(await deps.clips())));

  // ---- lessons

  app.post(
    "/api/lesson/start",
    costly,
    handle((req, res) => {
      const { lessonId, mode } = v.start(req.body);
      const lesson = db.getLesson(lessonId);
      if (!lesson || lesson.words.length === 0) throw new v.BadRequest("This lesson no longer exists.", 404);
      // Too many open lessons: close the one that has been idle longest.
      while (sessions.size >= maxSessions) {
        const oldest = [...sessions.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0];
        drop(oldest.session.id);
      }
      // A lesson left part-way today carries on where it stopped.
      const open = db.openRun(lesson.id, mode);
      const kept = open && restoreSession(randomUUID(), open.state);
      const resumed = open && kept && db.wordsExist(kept.words.map((w) => Number(w.id))) ? { runId: open.runId, session: kept } : null;
      if (resumed) {
        // The same lesson may still be open from before the pupil left.
        for (const [id, other] of sessions) if (other.runId === resumed.runId) drop(id);
      }
      const session = resumed?.session ?? newSession(randomUUID(), lesson, mode, mode === "full" ? db.weakWords(lesson.childId, lesson.id) : []);
      const live: Live = {
        session,
        teacher: deps.newTeacher(),
        runId: resumed?.runId ?? db.startRun(lesson.id, mode, session.words.length),
        lastUsed: Date.now(),
        busy: false,
      };
      sessions.set(session.id, live);
      return reply(res, live, async () => ({ d: resumed ? resume(session) : start(session), heard: "", said: resumed ? "[came back]" : "", sttMs: 0 }));
    }),
  );

  // The child's speech: raw 32-bit float samples, 16 kHz, mono.
  app.post(
    "/api/lesson/:id/speech",
    express.raw({ type: "application/octet-stream", limit: v.LIMITS.speechBytes }),
    handle((req, res) => {
      const live = find(req);
      const samples = v.speech(req.body);
      return reply(res, live, async () => {
        const { heard, ms, by } = await deps.hear(live.session, samples);
        log(`[hear] ${JSON.stringify(heard)} by the ${by} model in ${Math.round(ms)} ms`);
        return { d: onSpeech(live.session, heard), heard, said: heard || "[nothing heard]", sttMs: ms };
      });
    }),
  );

  app.post(
    "/api/lesson/:id/tap",
    handle((req, res) => {
      const live = find(req);
      const choice = v.choice(req.body);
      return reply(res, live, async () => {
        const said = tapLabel(live.session, choice);
        return { d: onTap(live.session, choice), heard: "", said, sttMs: 0 };
      });
    }),
  );

  // ---- pupils

  app.get("/api/children", (_req, res) => {
    res.json(db.listChildren());
  });

  app.get(
    "/api/children/:id/home",
    handle((req, res) => {
      const home = db.childHome(v.id(req.params.id, "pupil"));
      if (!home) throw new v.BadRequest("This pupil no longer exists.", 404);
      res.json(home);
    }),
  );

  // ---- the parent page

  const pin = options.parentPin ?? "";
  const pinMatches = (given: unknown) => typeof given === "string" && timingSafeEqual(sha(given), sha(pin));

  /**
   * Checks the PIN sent in the X-Parent-Pin header. After too many wrong ones
   * from an address, every attempt from it is refused for a minute, right or
   * wrong, so that guessing all the digits is not practical.
   */
  function checkPin(req: express.Request): "ok" | "wrong" | "locked" {
    if (!pin) return "ok";
    const who = req.ip ?? "";
    if (limits.wrongPins.blocked(who)) return "locked";
    if (pinMatches(req.headers["x-parent-pin"])) return "ok";
    limits.wrongPins.allow(who);
    return "wrong";
  }
  const LOCKED = { error: "Too many wrong PINs. Wait a minute." };

  /** Whether a PIN is needed, and whether the one sent is right. Never reveals the PIN. */
  app.get("/api/parent/status", (req, res) => {
    if (!pin) return void res.json({ pinRequired: false, ok: true });
    // Asking without a PIN is how the page finds out one is needed; it is not a guess.
    if (req.headers["x-parent-pin"] === undefined) return void res.json({ pinRequired: true, ok: false });
    const result = checkPin(req);
    if (result === "locked") return void res.status(429).json(LOCKED);
    res.json({ pinRequired: true, ok: result === "ok" });
  });

  const parent = express.Router();
  parent.use((req, res, next) => {
    const result = checkPin(req);
    if (result === "ok") return next();
    if (result === "locked") return void res.status(429).json(LOCKED);
    res.status(401).json({ error: "The parent PIN is needed." });
  });

  parent.post(
    "/children",
    handle((req, res) => res.json(db.getChild(db.addChild(v.child(req.body))))),
  );

  parent.delete(
    "/children/:id",
    handle((req, res) => {
      db.deleteChild(v.id(req.params.id, "pupil"));
      res.json({ ok: true });
    }),
  );

  parent.post(
    "/propose",
    costly,
    handle(async (req, res) => res.json(await deps.propose(v.proposeText(req.body)))),
  );

  parent.post(
    "/lessons",
    handle((req, res) => {
      const { childId, title, words } = v.lesson(req.body);
      const child = db.getChild(childId);
      if (!child) throw new v.BadRequest("Choose a pupil.");
      res.json({ lessons: db.addLessons(child.id, title, words, child.wordsPerLesson) });
    }),
  );

  parent.delete(
    "/lessons/:id",
    handle((req, res) => {
      db.deleteLesson(v.id(req.params.id, "lesson"));
      res.json({ ok: true });
    }),
  );

  parent.get(
    "/children/:id/results",
    handle((req, res) => res.json(db.results(v.id(req.params.id, "pupil")))),
  );

  parent.get(
    "/runs/:id/transcript",
    handle((req, res) => res.json(db.getTranscript(v.id(req.params.id, "run")))),
  );

  app.use("/api/parent", parent);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  // Errors: a message that is safe to show, never a stack trace or internal detail.
  app.use((err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err instanceof v.BadRequest) return void res.status(err.status).json({ error: err.message });
    if (err.type === "entity.too.large") return void res.status(413).json({ error: "That is too large." });
    if (err.status && err.status >= 400 && err.status < 500) return void res.status(err.status).json({ error: "The request is not valid." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong." });
  });

  return { app, sessions };
}
