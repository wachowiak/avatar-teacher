import { useCallback, useEffect, useRef, useState } from "react";
import type { Turn } from "../shared/types.ts";
import { audioContext, playSpeech, startRecording, type Recording } from "./audio.ts";
import { Avatar } from "./Avatar.tsx";

type Status = "idle" | "loading" | "speaking" | "waiting" | "recording" | "thinking";

const MAX_RECORDING_MS = 8000;

async function post(url: string, init: RequestInit): Promise<Turn> {
  const res = await fetch(url, { method: "POST", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `The server answered ${res.status}.`);
  return body as Turn;
}

export function App() {
  const [status, setStatus] = useState<Status>("idle");
  const [turn, setTurn] = useState<Turn | null>(null);
  const [mouth, setMouth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [captions, setCaptions] = useState(true);
  const [polish, setPolish] = useState(false);
  const [details, setDetails] = useState(false);
  const recording = useRef<Recording | null>(null);
  const opening = useRef(false);

  const present = useCallback(async (next: Turn) => {
    setTurn(next);
    setStatus("speaking");
    await playSpeech(next.audio, setMouth);
    setStatus("waiting");
  }, []);

  const run = useCallback(
    async (request: () => Promise<Turn>, busy: Status) => {
      setError(null);
      setStatus(busy);
      try {
        await present(await request());
      } catch (e) {
        setError((e as Error).message);
        setStatus(turn ? "waiting" : "idle");
      }
    },
    [present, turn],
  );

  const begin = () => {
    audioContext(); // unlock sound while we are inside a tap
    void run(() => post("/api/lesson/start", {}), "loading");
  };

  const finishRecording = useCallback(async () => {
    const rec = recording.current;
    recording.current = null;
    if (!rec || !turn) return;
    await run(async () => {
      const samples = await rec.stop();
      return post(`/api/lesson/${turn.sessionId}/speech`, {
        headers: { "Content-Type": "application/octet-stream" },
        body: samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength) as ArrayBuffer,
      });
    }, "thinking");
  }, [run, turn]);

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
    if (status !== "waiting" || !turn) return;
    void run(
      () =>
        post(`/api/lesson/${turn.sessionId}/tap`, {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ choice }),
        }),
      "thinking",
    );
  };

  const repeat = async () => {
    if (status !== "waiting" || !turn) return;
    setStatus("speaking");
    await playSpeech(turn.audio, setMouth);
    setStatus("waiting");
  };

  // Stop by itself if the child forgets to tap again.
  useEffect(() => {
    if (status !== "recording") return;
    const timer = setTimeout(() => void finishRecording(), MAX_RECORDING_MS);
    return () => clearTimeout(timer);
  }, [status, finishRecording]);

  useEffect(() => () => recording.current?.cancel(), []);

  const screen = turn?.screen;
  const done = screen?.phase === "done";
  const expression = status === "thinking" || status === "recording" ? "thinking" : (turn?.expression ?? "happy");

  return (
    <main className="app">
      <header className="bar">
        <div className="stars" aria-label={`${screen?.stars ?? 0} stars`}>
          {Array.from({ length: screen?.totalStars ?? 0 }, (_, i) => (
            <span key={i} className={i < (screen?.stars ?? 0) ? "star on" : "star"}>★</span>
          ))}
        </div>
        <div className="options">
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
          {!turn && status !== "loading" && (
            <button className="start" onClick={begin}>▶ Start the lesson</button>
          )}
          {status === "loading" && <p className="hint">Pip is waking up…</p>}

          {screen?.picture && (
            <div className={`card ${done ? "trophy" : ""}`}>
              <div className="picture">{screen.picture}</div>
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

      {turn && captions && (
        <section className="captions">
          <p className="en">{turn.say}</p>
          {polish && turn.pl && <p className="pl">{turn.pl}</p>}
        </section>
      )}

      {turn && !done && (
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

      {done && turn && (
        <section className="controls">
          {turn.weakWords.length > 0 && <p className="hint">To practise again: {turn.weakWords.join(", ")}</p>}
          <button className="start" disabled={status !== "waiting"} onClick={begin}>↻ Again</button>
        </section>
      )}

      {error && <p className="error">{error}</p>}

      {details && turn && (
        <p className="details">
          heard: “{turn.heard || "—"}” · understanding {turn.timings.stt} ms · thinking {turn.timings.claude} ms
          {turn.timings.claudeFallback ? " (fallback line)" : ""} · voice {turn.timings.tts} ms · total{" "}
          {turn.timings.stt + turn.timings.claude + turn.timings.tts} ms
        </p>
      )}
    </main>
  );
}
