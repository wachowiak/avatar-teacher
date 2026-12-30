import { useCallback, useEffect, useState } from "react";
import type { ChildInfo, LessonResults, TranscriptLine, WordDraft, WordStatus } from "../shared/types.ts";
import { api, parentPin } from "./api.ts";

const STATUS: Record<WordStatus, string> = {
  new: "not checked yet",
  practising: "right once",
  learnt: "learnt",
  weak: "weak",
};

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

// ---- pupils

function Pupils({ pupils, reload }: { pupils: ChildInfo[]; reload: () => void }) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState("");
  const [reads, setReads] = useState(true);
  const [perLesson, setPerLesson] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    setError(null);
    try {
      await api.post("/api/parent/children", { name, emoji, reads, wordsPerLesson: Number(perLesson) || undefined });
      setName("");
      setEmoji("");
      setPerLesson("");
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = async (c: ChildInfo) => {
    if (!confirm(`Delete ${c.name} with all lessons and results?`)) return;
    await api.del(`/api/parent/children/${c.id}`);
    reload();
  };

  return (
    <section className="panel">
      <h2>Pupils</h2>
      {pupils.length > 0 && (
        <table>
          <thead>
            <tr><th>Pupil</th><th>Lesson style</th><th>Words per lesson</th><th /></tr>
          </thead>
          <tbody>
            {pupils.map((c) => (
              <tr key={c.id}>
                <td>{c.emoji} {c.name}</td>
                <td>{c.reads ? "Reads: captions on" : "Does not read yet: voice and pictures"}</td>
                <td>{c.wordsPerLesson}</td>
                <td><button className="quiet" onClick={() => remove(c)}>Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        <label>Name <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" /></label>
        <label>Picture <input className="narrow" value={emoji} onChange={(e) => setEmoji(e.target.value)} placeholder="🙂" /></label>
        <label className="check"><input type="checkbox" checked={reads} onChange={(e) => setReads(e.target.checked)} /> Can read</label>
        <label>Words per lesson <input className="narrow" inputMode="numeric" value={perLesson} onChange={(e) => setPerLesson(e.target.value)} placeholder={reads ? "10" : "6"} /></label>
        <button onClick={add} disabled={!name.trim()}>Add pupil</button>
      </div>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

// ---- new lesson

function NewLesson({ pupils, onSaved }: { pupils: ChildInfo[]; onSaved: (childId: number) => void }) {
  const [childId, setChildId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [words, setWords] = useState<WordDraft[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const child = pupils.find((c) => c.id === childId) ?? pupils[0];
  const parts = words && child ? Math.ceil(words.filter((w) => w.word.trim()).length / child.wordsPerLesson) : 0;
  const noPicture = words?.filter((w) => w.word.trim() && !w.emoji?.trim()).length ?? 0;

  const prepare = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const out = await api.post<{ words: WordDraft[]; note: string | null }>("/api/parent/propose", { text });
      setWords(out.words);
      setNote(out.words.length === 0 ? "No words found in the list." : out.note);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  const change = (i: number, patch: Partial<WordDraft>) =>
    setWords((ws) => ws && ws.map((w, j) => (j === i ? { ...w, ...patch } : w)));

  const save = async () => {
    if (!child || !words) return;
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/parent/lessons", { childId: child.id, title, words });
      setTitle("");
      setText("");
      setWords(null);
      onSaved(child.id);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  if (pupils.length === 0) return null;
  return (
    <section className="panel">
      <h2>New lesson</h2>
      <div className="row">
        <label>
          For{" "}
          <select value={child?.id} onChange={(e) => setChildId(Number(e.target.value))}>
            {pupils.map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select>
        </label>
        <label className="grow">Title <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Unit 3: Animals" /></label>
      </div>
      <label className="block">
        Words, one per line or separated by commas. To give the Polish meaning yourself, write “cat - kot”.
        <textarea rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={"cat\ndog\nschool bag - plecak"} />
      </label>
      <button onClick={prepare} disabled={busy || !text.trim()}>{busy && !words ? "Preparing…" : "Prepare the words"}</button>
      {note && <p className="note">{note}</p>}

      {words && words.length > 0 && (
        <>
          <p className="note">
            Check the Polish meanings and pictures, then save.
            {noPicture > 0 && ` ${noPicture} word${noPicture > 1 ? "s have" : " has"} no picture: in the check the Polish meaning is shown as text instead, which only works for a child who reads.`}
            {parts > 1 && ` ${child!.name} gets ${child!.wordsPerLesson} words per lesson at most, so this becomes ${parts} lessons.`}
          </p>
          <table className="words">
            <thead>
              <tr><th>English</th><th>Polish</th><th>Picture</th><th /></tr>
            </thead>
            <tbody>
              {words.map((w, i) => (
                <tr key={i}>
                  <td><input value={w.word} onChange={(e) => change(i, { word: e.target.value })} /></td>
                  <td><input value={w.pl} onChange={(e) => change(i, { pl: e.target.value })} /></td>
                  <td><input className="narrow" value={w.emoji ?? ""} onChange={(e) => change(i, { emoji: e.target.value || null })} placeholder="none" /></td>
                  <td><button className="quiet" onClick={() => setWords(words.filter((_, j) => j !== i))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button onClick={save} disabled={busy || !title.trim()}>
            {parts > 1 ? `Save ${parts} lessons` : "Save lesson"}
          </button>
          {!title.trim() && <span className="note"> Give the lesson a title first.</span>}
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

// ---- results

function Transcript({ runId }: { runId: number }) {
  const [lines, setLines] = useState<TranscriptLine[] | null>(null);
  useEffect(() => {
    api.get<TranscriptLine[]>(`/api/parent/runs/${runId}/transcript`).then(setLines, () => setLines([]));
  }, [runId]);
  if (!lines) return <p className="note">Loading…</p>;
  if (lines.length === 0) return <p className="note">Nothing was said.</p>;
  return (
    <ol className="transcript">
      {lines.map((l, i) => (
        <li key={i} className={l.who}><b>{l.who === "child" ? "Pupil" : "Pip"}:</b> {l.text}</li>
      ))}
    </ol>
  );
}

function Results({ pupils, childId, setChildId, version }: { pupils: ChildInfo[]; childId: number | null; setChildId: (id: number) => void; version: number }) {
  const [lessons, setLessons] = useState<LessonResults[] | null>(null);
  const [openRun, setOpenRun] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const child = pupils.find((c) => c.id === childId) ?? pupils[0];

  useEffect(() => {
    if (!child) return;
    setLessons(null);
    api.get<LessonResults[]>(`/api/parent/children/${child.id}/results`).then(setLessons, () => setLessons([]));
  }, [child?.id, version, tick]);

  const remove = async (l: LessonResults) => {
    if (!confirm(`Delete the lesson “${l.title}” and its results?`)) return;
    await api.del(`/api/parent/lessons/${l.id}`);
    setTick((t) => t + 1);
  };

  if (!child) return null;
  const all = lessons?.flatMap((l) => l.words) ?? [];
  const count = (s: WordStatus) => all.filter((w) => w.status === s).length;
  const finished = lessons?.reduce((n, l) => n + l.runs.filter((r) => r.finishedAt).length, 0) ?? 0;

  return (
    <section className="panel">
      <h2>Results</h2>
      <div className="row">
        <label>
          Pupil{" "}
          <select value={child.id} onChange={(e) => setChildId(Number(e.target.value))}>
            {pupils.map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          </select>
        </label>
        <button className="quiet" onClick={() => setTick((t) => t + 1)}>Refresh</button>
      </div>
      {lessons && lessons.length === 0 && <p className="note">No lessons yet for {child.name}.</p>}
      {lessons && lessons.length > 0 && (
        <p className="summary">
          {finished} lesson run{finished === 1 ? "" : "s"} finished · {count("learnt")} words learnt · {count("practising")} right once ·{" "}
          {count("weak")} weak · {count("new")} not checked yet
        </p>
      )}
      {lessons?.map((l) => (
        <article key={l.id} className="lesson">
          <header>
            <h3>{l.title}</h3>
            <span className="note">added {day(l.createdAt)}</span>
            <button className="quiet" onClick={() => remove(l)}>Delete</button>
          </header>
          <div className="chips">
            {l.words.map((w, i) => (
              <span key={i} className={`chip ${w.status}`} title={`${STATUS[w.status]}${w.wrong ? `, wrong ${w.wrong}×` : ""}`}>
                {w.emoji} {w.word} <small>{w.pl}</small>
              </span>
            ))}
          </div>
          {l.runs.length === 0 ? (
            <p className="note">Not started yet.</p>
          ) : (
            <table>
              <thead>
                <tr><th>When</th><th>Kind</th><th>Stars</th><th /></tr>
              </thead>
              <tbody>
                {l.runs.map((r) => (
                  <tr key={r.id}>
                    <td>{day(r.startedAt)}, {time(r.startedAt)}</td>
                    <td>{r.mode === "full" ? "Lesson" : "Check"}</td>
                    <td>{r.finishedAt ? `${r.stars} of ${r.total}` : "not finished"}</td>
                    <td>
                      <button className="quiet" onClick={() => setOpenRun(openRun === r.id ? null : r.id)}>
                        {openRun === r.id ? "Hide transcript" : "Transcript"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {l.runs.some((r) => r.id === openRun) && <Transcript runId={openRun!} />}
        </article>
      ))}
      <p className="legend">
        <span className="chip learnt">learnt</span> right in the check on two different days ·{" "}
        <span className="chip practising">right once</span> · <span className="chip weak">weak</span> last answer was wrong ·{" "}
        <span className="chip new">not checked yet</span>
      </p>
    </section>
  );
}

interface PinStatus {
  pinRequired: boolean;
  ok: boolean;
}

/** Asks for the parent PIN when the server is set up with one. */
function PinGate({ onOpen }: { onOpen: () => void }) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    parentPin.set(pin);
    try {
      const status = await api.get<PinStatus>("/api/parent/status");
      if (status.ok) return onOpen();
      setError("That PIN is not right.");
    } catch (err) {
      setError((err as Error).message);
    }
    parentPin.clear();
    setPin("");
  }

  return (
    <section className="panel">
      <h2>Parent PIN</h2>
      <form className="row" onSubmit={submit}>
        <input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          aria-label="Parent PIN"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
        />
        <button type="submit" disabled={!pin}>
          Open
        </button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

export function Parent() {
  const [open, setOpen] = useState<boolean | null>(null);
  const [children, setChildren] = useState<ChildInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultsFor, setResultsFor] = useState<number | null>(null);
  const [version, setVersion] = useState(0);

  const reload = useCallback(() => {
    api.get<ChildInfo[]>("/api/children").then(setChildren, (e: Error) => setError(e.message));
  }, []);
  useEffect(reload, [reload]);
  useEffect(() => {
    api.get<PinStatus>("/api/parent/status").then(
      (status) => {
        if (!status.ok) parentPin.clear();
        setOpen(status.ok);
      },
      (e: Error) => setError(e.message),
    );
  }, []);

  return (
    <main className="parent">
      <header className="parent-bar">
        <h1>Avatar Teacher: parent page</h1>
        <a href="#/">← Back to the lessons</a>
      </header>
      {error && <p className="error">{error}</p>}
      {open === false && <PinGate onOpen={() => setOpen(true)} />}
      {open && children && (
        <>
          <Pupils pupils={children} reload={reload} />
          <NewLesson
            pupils={children}
            onSaved={(id) => {
              setResultsFor(id);
              setVersion((v) => v + 1);
            }}
          />
          <Results pupils={children} childId={resultsFor} setChildId={setResultsFor} version={version} />
        </>
      )}
    </main>
  );
}
