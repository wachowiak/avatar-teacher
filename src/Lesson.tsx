import { useCallback, useEffect, useRef, useState } from "react";
import type { ChildInfo, Clips, Expression, Screen, StreamEvent } from "../shared/types.ts";
import { audioContext, playSpeech, startRecording, type Recording } from "./audio.ts";
import { Avatar } from "./Avatar.tsx";

type Status = "idle" | "loading" | "speaking" | "waiting" | "recording" | "thinking";
type Timings = Extract<StreamEvent, { type: "done" }>["timings"];

/** What is on screen for the current turn; filled in as the reply arrives. */
interface View {
  sessionId: string;
  heard: string;
  expression: Expression;
  /** Null only before the first picture of a lesson has been shown. */
  screen: Screen | null;
  /** The teacher's sentences that have started playing. */
  said: string[];
  pl: string;
  weakWords: string[];
  timings: Timings | null;
}

const MAX_RECORDING_MS = 8000;
const pick = <T,>(items: T[]): T | undefined => items[Math.floor(Math.random() * items.length)];

/** Reads a reply that arrives one JSON object per line. */
async function* events(res: Response): AsyncGenerator<StreamEvent> {
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `The server answered ${res.status}.`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line) as StreamEvent;
    }
    if (done) return;
  }
}

interface Props {
  child: ChildInfo;
  lessonId: number;
  mode: "full" | "recheck";
  /** Leaves the lesson and goes back to the pupil's page. */
  onExit: () => void;
}

/** One run of a lesson. It starts by itself; the tap that opened it has already unlocked sound. */
export function Lesson({ child, lessonId, mode, onExit }: Props) {
  const [status, setStatus] = useState<Status>("idle");
  const [view, setView] = useState<View | null>(null);
  const [mouth, setMouth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [captions, setCaptions] = useState(child.reads);
  const [polish, setPolish] = useState(false);
  const [details, setDetails] = useState(false);
  const recording = useRef<Recording | null>(null);
  const opening = useRef(false);
  const clips = useRef<Clips | null>(null);
  /** Audio of the current line, sentence by sentence, for the "hear it again" button. */
  const line = useRef<string[]>([]);
  const sessionId = useRef<string | null>(null);

  /** Sends a request and plays the reply as it arrives. */
  const run = useCallback(async (request: () => Promise<Response>, busy: Status) => {
    setError(null);
    setStatus(busy);
    // Sounds are queued so each plays after the previous one, while later ones are still arriving.
    let queue = Promise.resolve();
    const play = (audio: string, before?: () => void) => {
      queue = queue.then(() => {
        before?.();
        setStatus("speaking");
        return playSpeech(audio, setMouth);
      });
    };
    // The screen of the next task waits here while the teacher reacts to the last answer.
    let pending: Screen | null = null;
    const show = () => {
      const next = pending;
      pending = null;
      if (next) setView((v) => v && { ...v, screen: next });
    };
    try {
      for await (const event of events(await request())) {
        if (event.type === "verdict") {
          const fresh = sessionId.current !== event.sessionId;
          sessionId.current = event.sessionId;
          line.current = [];
          pending = event.screen;
          const stars = event.screen.stars;
          setView((v) => ({
            sessionId: event.sessionId,
            heard: event.heard,
            expression: event.expression,
            // A new star shows at once; the new picture does not.
            screen: fresh || !v?.screen ? null : { ...v.screen, stars },
            said: [],
            pl: "",
            weakWords: [],
            timings: null,
          }));
          const clip = event.reaction && pick(clips.current?.[event.reaction] ?? []);
          if (clip) play(clip);
        } else if (event.type === "speech") {
          line.current.push(event.audio);
          play(event.audio, () => {
            if (event.show) show();
            setView((v) => v && { ...v, said: [...v.said, event.text] });
          });
        } else if (event.type === "done") {
          setView((v) => v && { ...v, pl: event.pl, weakWords: event.weakWords, timings: event.timings });
        } else {
          throw new Error(event.error);
        }
      }
      await queue;
      show(); // in case no sentence was marked
    } catch (e) {
      await queue.catch(() => {});
      show();
      setError((e as Error).message);
    }
    setStatus(sessionId.current ? "waiting" : "idle");
  }, []);

  const begin = useCallback(() => {
    audioContext();
    sessionId.current = null;
    if (!clips.current) {
      fetch("/api/clips")
        .then((r) => r.json())
        .then((c: Clips) => (clips.current = c))
        .catch(() => {});
    }
    void run(
      () =>
        fetch("/api/lesson/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lessonId, mode }),
        }),
      "loading",
    );
  }, [run, lessonId, mode]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
  }, [begin]);

  const finishRecording = useCallback(async () => {
    const rec = recording.current;
    recording.current = null;
    const id = sessionId.current;
    if (!rec || !id) return;
    await run(async () => {
      const samples = await rec.stop();
      return fetch(`/api/lesson/${id}/speech`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength) as ArrayBuffer,
      });
    }, "thinking");
  }, [run]);

  const talk = async () => {
    if (status === "recording") return void finishRecording();
    // Opening the microphone takes a moment; a second tap in that time must not open it twice.
    if (status !== "waiting" || opening.current) return;
    setError(null);
    opening.current = true;
    try {
      recording.current = await startRecording();
      setStatus("recording");
    } catch {
      setError("The microphone is not available. Allow it in the browser and try again.");
    } finally {
      opening.current = false;
    }
  };

  const tap = (choice: string) => {
    const id = sessionId.current;
    if (status !== "waiting" || !id) return;
    void run(
      () =>
        fetch(`/api/lesson/${id}/tap`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        }),
      "thinking",
    );
  };

  const repeat = async () => {
    if (status !== "waiting") return;
    setStatus("speaking");
    for (const audio of line.current) await playSpeech(audio, setMouth);
    setStatus("waiting");
  };

  // Stop by itself if the child forgets to tap again.
  useEffect(() => {
    if (status !== "recording") return;
    const timer = setTimeout(() => void finishRecording(), MAX_RECORDING_MS);
    return () => clearTimeout(timer);
  }, [status, finishRecording]);

  useEffect(() => () => recording.current?.cancel(), []);

  const screen = view?.screen;
  const done = screen?.phase === "done";
  const listening = status === "recording" || (status === "thinking" && view !== null && view.said.length > 0);
  const expression = listening ? "thinking" : (view?.expression ?? "happy");
  const t = view?.timings;

  return (
    <main className="app">
      <header className="bar">
        <div className="stars" aria-label={`${screen?.stars ?? 0} stars`}>
          {Array.from({ length: screen?.totalStars ?? 0 }, (_, i) => (
            <span key={i} className={i < (screen?.stars ?? 0) ? "star on" : "star"}>★</span>
          ))}
        </div>
        <div className="options">
          <button className="link" onClick={onExit} aria-label="Leave the lesson">✕ {child.name}</button>
          <label><input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} /> Captions</label>
          <label><input type="checkbox" checked={polish} onChange={(e) => setPolish(e.target.checked)} /> Polski</label>
          <label><input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} /> Timings</label>
        </div>
      </header>

      {screen && (
        <div className="progress" aria-hidden>
          <div style={{ width: `${(100 * screen.progress.done) / screen.progress.total}%` }} />
        </div>
      )}

      <section className="stage">
        <div className={`fox ${status}`}>
          <Avatar mouth={mouth} expression={expression} />
        </div>

        <div className="board">
          {!view?.screen && status === "loading" && <p className="hint">Pip is waking up…</p>}

          {screen && (screen.picture || screen.promptPl || screen.label) && (
            <div key={screen.picture ?? screen.promptPl ?? screen.label} className={`card ${done ? "trophy" : ""}`}>
              {screen.picture && <div className="picture">{screen.picture}</div>}
              {screen.promptPl && <div className="prompt">{screen.promptPl}</div>}
              {captions && screen.label && (
                <div className="label">
                  {screen.label}
                  {polish && screen.labelPl && <small> ({screen.labelPl})</small>}
                </div>
              )}
            </div>
          )}

          {screen?.choices && (
            <div className="choices">
              {screen.choices.map((c) => (
                <button key={c.id} className="choice" disabled={status !== "waiting"} onClick={() => tap(c.id)}>
                  {c.emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {view && captions && (
        <section className="captions">
          <p className="en">{view.said.join(" ") || "…"}</p>
          {polish && view.pl && <p className="pl">{view.pl}</p>}
        </section>
      )}

      {view && !done && (
        <section className="controls">
          <button className="again" disabled={status !== "waiting"} onClick={repeat} aria-label="Hear it again">🔁</button>
          {screen?.expect === "speech" && (
            <button
              className={`talk ${status}`}
              disabled={status !== "waiting" && status !== "recording"}
              onClick={talk}
            >
              {status === "recording" ? "■ Tap when done" : status === "thinking" ? "…" : "🎤 Tap to talk"}
            </button>
          )}
          {screen?.expect === "tap" && <p className="hint">👆 Tap a picture</p>}
        </section>
      )}

      {done && view && (
        <section className="controls">
          {view.weakWords.length > 0 && <p className="hint">To practise again: {view.weakWords.join(", ")}</p>}
          <button className="start" disabled={status !== "waiting"} onClick={onExit}>✓ Done</button>
        </section>
      )}

      {error && (
        <p className="error">
          {error} <button className="link" onClick={onExit}>Go back</button>
        </p>
      )}

      {details && view && (
        <p className="details">
          heard: “{view.heard || "—"}”
          {t &&
            ` · listening ${t.stt} ms · Claude ${t.claude} ms${t.claudeFallback ? " (fallback line)" : ""} · first sentence ready after ${t.firstAudio} ms · whole reply ${t.total} ms`}
        </p>
      )}
    </main>
  );
}
