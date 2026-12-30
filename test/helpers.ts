import "./guard.ts";

import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { StreamEvent } from "../shared/types.ts";
import { createApp, type Options } from "../server/app.ts";
import { parseList } from "../server/propose.ts";

// A fallback line is expected in most tests; keep the output readable.
console.warn = () => {};

export interface TestServer {
  url: string;
  port: number;
  /** What the child will be "heard" saying on the next speech turns. */
  heard: string[];
  /** Replies the stand-in teacher gives; when empty it fails, and the fallback line is used. */
  teacherReplies: string[];
  /** Every prompt the teacher was asked. */
  prompts: string[];
  /** Every sentence sent to the voice. */
  spoken: string[];
  closedTeachers: number;
  /** How long the stand-in for listening takes, to test turns that overlap. */
  hearDelayMs: number;
  /** Set to make the word-proposal step throw. */
  proposeError: Error | null;
  sessions: ReturnType<typeof createApp>["sessions"];
  close(): Promise<void>;
}

const servers: http.Server[] = [];

/** Starts the real API on a free port, with stand-ins for Claude, the voice and the speech models. */
export async function startServer(options: Options = {}): Promise<TestServer> {
  const t: TestServer = {
    url: "",
    port: 0,
    heard: [],
    teacherReplies: [],
    prompts: [],
    spoken: [],
    closedTeachers: 0,
    hearDelayMs: 0,
    proposeError: null,
    sessions: new Map(),
    close: async () => {},
  };
  const { app, sessions } = createApp(
    {
      newTeacher: () => ({
        async ask(prompt) {
          t.prompts.push(prompt);
          const reply = t.teacherReplies.shift();
          if (reply === undefined) throw new Error("the stand-in teacher has nothing to say");
          return reply;
        },
        close() {
          t.closedTeachers += 1;
        },
      }),
      async speak(text) {
        t.spoken.push(text);
        return { wav: Buffer.from("RIFF-test-audio") };
      },
      async hear() {
        if (t.hearDelayMs) await new Promise((r) => setTimeout(r, t.hearDelayMs));
        return { heard: t.heard.shift() ?? "", ms: 0, by: "fast" };
      },
      async propose(text) {
        if (t.proposeError) throw t.proposeError;
        return { words: parseList(text).map((e) => ({ word: e.word, pl: e.pl || "pl", emoji: null })), note: null };
      },
      async clips() {
        return { good: ["Z29vZA=="], retry: ["cmV0cnk="] };
      },
    },
    { log: () => {}, rate: { all: 1e9, costly: 1e9, wrongPins: 5 }, ...options },
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  t.port = (server.address() as AddressInfo).port;
  t.url = `http://127.0.0.1:${t.port}`;
  t.sessions = sessions;
  t.close = async () => {
    server.closeAllConnections();
    server.close();
  };
  return t;
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  // Tests read whatever the API returned; they assert on it themselves.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
}

export async function call(
  t: TestServer,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const isRaw = typeof body === "string" || body instanceof Uint8Array;
  const res = await fetch(t.url + path, {
    method,
    headers: { ...(body !== undefined && !isRaw ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : isRaw ? (body as BodyInit) : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON (a streamed reply, for example)
  }
  return { status: res.status, headers: res.headers, text, json };
}

/** A request with headers that fetch() refuses to set, such as Host. */
export function rawRequest(
  t: TestServer,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: t.port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Reads a streamed lesson reply: one JSON object per line. */
export function events(reply: Reply): StreamEvent[] {
  return reply.text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as StreamEvent);
}

export const samples = (count = 16000, value = 0.1) => new Uint8Array(new Float32Array(count).fill(value).buffer);

export function speak(t: TestServer, sessionId: string, heard: string): Promise<Reply> {
  t.heard.push(heard);
  return call(t, "POST", `/api/lesson/${sessionId}/speech`, samples(), { "Content-Type": "application/octet-stream" });
}

export const tap = (t: TestServer, sessionId: string, choice: string) =>
  call(t, "POST", `/api/lesson/${sessionId}/tap`, { choice });

export const ANIMALS = [
  { word: "cat", pl: "kot", emoji: "🐱" },
  { word: "dog", pl: "pies", emoji: "🐶" },
  { word: "bird", pl: "ptak", emoji: "🐦" },
];

/** Adds a pupil and one lesson through the API; returns their ids. */
export async function seed(t: TestServer, words = ANIMALS, pin?: string) {
  const headers: Record<string, string> = pin ? { "X-Parent-Pin": pin } : {};
  const child = await call(t, "POST", "/api/parent/children", { name: "Ola", emoji: "🦊", reads: true }, headers);
  const made = await call(t, "POST", "/api/parent/lessons", { childId: child.json.id, title: "Animals", words }, headers);
  return { childId: child.json.id as number, lessonId: made.json.lessons[0] as number };
}

/**
 * Plays a lesson to the end through the API. `answer` decides what the child
 * says for the word being asked; by default the child always knows it.
 */
export async function playLesson(
  t: TestServer,
  lessonId: number,
  mode: "full" | "recheck" = "full",
  answer: (word: string, kind: string) => string = (word) => word,
) {
  const all: StreamEvent[] = [];
  let reply = await call(t, "POST", "/api/lesson/start", { lessonId, mode });
  let batch = events(reply);
  all.push(...batch);
  const first = batch[0];
  if (first?.type !== "verdict") throw new Error(`the lesson did not start: ${reply.text}`);
  const id = first.sessionId;
  for (let turns = 0; turns < 300; turns++) {
    const session = t.sessions.get(id)?.session;
    const step = session?.steps[session.at];
    if (!session || !step) return { id, events: all, turns };
    reply = step.kind === "tap" ? await tap(t, id, step.word.id) : await speak(t, id, answer(step.word.word, step.kind));
    batch = events(reply);
    all.push(...batch);
  }
  throw new Error("the lesson did not end within 300 turns");
}

process.on("exit", () => servers.forEach((s) => s.close()));
