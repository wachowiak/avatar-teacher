import { useEffect, useState } from "react";
import type { ChildHome, ChildInfo, LessonSummary } from "../shared/types.ts";
import { api } from "./api.ts";
import { audioContext } from "./audio.ts";
import { Avatar } from "./Avatar.tsx";

/** "Who is learning today?": each pupil taps their own picture. */
export function Picker({ onPick }: { onPick: (childId: number) => void }) {
  const [children, setChildren] = useState<ChildInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<ChildInfo[]>("/api/children").then(setChildren, (e: Error) => setError(e.message));
  }, []);

  return (
    <main className="app home">
      <div className="hero">
        <div className="fox small"><Avatar mouth={0} expression="happy" /></div>
        <h1>Who is learning today?</h1>
      </div>
      {error && <p className="error">{error}</p>}
      {children && children.length === 0 && (
        <p className="hint">No pupils yet. A parent adds them on the parent page.</p>
      )}
      <div className="pupils">
        {children?.map((c) => (
          <button key={c.id} className="pupil" onClick={() => onPick(c.id)}>
            <span className="face">{c.emoji}</span>
            <span>{c.name}</span>
          </button>
        ))}
      </div>
      <a className="parent-link" href="#/parent">For parents</a>
    </main>
  );
}

function Stars({ lesson }: { lesson: LessonSummary }) {
  if (lesson.lastStars === null) return null;
  const total = lesson.lastTotal ?? lesson.words;
  return (
    <span className="mini-stars" aria-label={`${lesson.lastStars} of ${total} stars`}>
      {"★".repeat(lesson.lastStars)}
      <span className="off">{"★".repeat(Math.max(0, total - lesson.lastStars))}</span>
    </span>
  );
}

interface HomeProps {
  childId: number;
  onBack: () => void;
  onStart: (child: ChildInfo, lessonId: number, mode: "full" | "recheck") => void;
}

/** A pupil's own page: one big button for today's lesson, and finished lessons to check again. */
export function ChildHomePage({ childId, onBack, onStart }: HomeProps) {
  const [home, setHome] = useState<ChildHome | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<ChildHome>(`/api/children/${childId}/home`).then(setHome, (e: Error) => setError(e.message));
  }, [childId]);

  const start = (lessonId: number, mode: "full" | "recheck") => {
    audioContext(); // unlock sound while we are inside a tap
    if (home) onStart(home.child, lessonId, mode);
  };

  return (
    <main className="app home">
      <header className="bar">
        <button className="link" onClick={onBack}>← Everyone</button>
      </header>
      {error && <p className="error">{error}</p>}
      {home && (
        <>
          <div className="hero">
            <div className="face big">{home.child.emoji}</div>
            <h1>Hi, {home.child.name}!</h1>
          </div>

          {home.today ? (
            <button className="start today" onClick={() => start(home.today!.id, "full")}>
              {home.today.inProgress ? "▶ Carry on" : "▶ Today's lesson"}
              {home.child.reads && <small>{home.today.title}</small>}
            </button>
          ) : (
            <p className="hint">{home.lessons.length ? "All lessons done! 🎉" : "No lesson yet. Ask a parent to add one."}</p>
          )}

          {home.lessons.length > 0 && (
            <section className="past">
              <h2>{home.child.reads ? "Check again" : "🔁"}</h2>
              {home.lessons.map((l) => (
                <button key={l.id} className="past-lesson" onClick={() => start(l.id, "recheck")}>
                  <span>{l.title}</span>
                  <Stars lesson={l} />
                </button>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
