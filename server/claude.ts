// The teacher's words come from Claude, through the Claude Code command line that
// is already logged in on this computer (`claude -p`). No API key is involved.
// Every option that would slow a reply or let it touch the machine is switched off:
// no tools, no MCP servers, no settings or CLAUDE.md files, no saved session.
//
// One `claude` process is kept open per lesson and fed one message per turn.
// That avoids about a second of start-up on every reply, and it lets the teacher
// remember what it already said, so praise and jokes do not repeat.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { normalize } from "./match.ts";

const MODEL = process.env.TEACHER_MODEL ?? "haiku";
const TIMEOUT_MS = Number(process.env.TEACHER_TIMEOUT_MS ?? 8000);

const SYSTEM = `You are Pip, a friendly and slightly silly cartoon fox who teaches English to a Polish child who is a beginner.
Each message tells you what to say now, in this one turn. Write exactly what Pip says out loud.
Some messages have two parts, "First:" (react to what the child just did) and "Then:" (start the next task). Answer those in two parts, EN1 and EN2. While EN1 is spoken the child still sees the old picture; the new one appears when EN2 starts. So EN1 must only react, and everything about the new task belongs in EN2.

Rules:
- English only, very simple words, short sentences. At most 18 words in total; shorter is better.
- Do only what the message asks for this turn. Never script the child's replies or later turns.
- Warm, playful, encouraging. Vary your praise. A tiny joke or a fox sound now and then is welcome.
- If told not to say a word, do not say it in any form.
- When asked to say a word, write it at least once as a normal whole word. Never split it with dots or hyphens (write apple, not ap-ple).
- Plain spoken text only: no emojis, no stage directions, no quotation marks, no lists.

Reply in exactly one of these formats and nothing else.

For a message with "First:" and "Then:":
EN1: <Pip's reaction to First>
EN2: <what Then asks for>
PL: <both parts in natural Polish, for subtitles; keep the English word being taught in English>

For any other message:
EN: <what Pip says in English>
PL: <the same in natural Polish, for subtitles; keep the English word being taught in English>`;

export interface Line {
  /** The reaction to the answer just given; empty when the line has only one part. */
  before: string;
  /** The new task, or the whole line when it has only one part. */
  after: string;
  pl: string;
  fallback: boolean;
}

/** What a lesson needs from the teacher; the tests supply a stand-in. */
export interface TeacherLike {
  ask(prompt: string): Promise<string>;
  close(): void;
}

/** A conversation with Claude that lasts for one lesson. */
export class Teacher implements TeacherLike {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private waiting: { resolve: (text: string) => void; reject: (e: Error) => void } | null = null;

  /** Starts the process ahead of the first question. */
  warm() {
    this.process();
  }

  private process(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn(
      "claude",
      [
        "-p",
        "--model", MODEL,
        "--tools", "",
        "--strict-mcp-config",
        "--setting-sources", "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--system-prompt", SYSTEM,
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--verbose",
      ],
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] },
    );
    this.child = child;
    this.buffer = "";
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-500)));
    child.stdout.on("data", (d) => {
      this.buffer += d;
      let nl: number;
      while ((nl = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        let msg: { type?: string; is_error?: boolean; result?: unknown };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.type !== "result" || !this.waiting) continue;
        const { resolve, reject } = this.waiting;
        this.waiting = null;
        if (msg.is_error || typeof msg.result !== "string") {
          reject(new Error(`claude returned an error: ${String(msg.result).slice(0, 300)}`));
        } else {
          resolve(msg.result);
        }
      }
    });
    const gone = (why: string) => {
      if (this.child === child) this.child = null;
      this.waiting?.reject(new Error(`${why} ${stderr}`.trim()));
      this.waiting = null;
    };
    child.on("error", (e) => gone(`could not run claude: ${e.message}`));
    child.on("close", (code) => gone(`claude stopped (exit ${code}).`));
    child.stdin.on("error", () => {});
    return child;
  }

  ask(prompt: string): Promise<string> {
    if (this.waiting) return Promise.reject(new Error("the teacher is still answering the previous turn"));
    const child = this.process();
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        // A late reply would be mistaken for the next turn's, so start afresh.
        this.waiting = null;
        this.close();
        reject(new Error(`claude did not answer within ${TIMEOUT_MS} ms`));
      }, TIMEOUT_MS);
      this.waiting = {
        resolve: (t) => (clearTimeout(timer), resolve(t)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
    });
  }

  close() {
    const child = this.child;
    this.child = null;
    child?.stdin.end();
    child?.kill();
  }
}

function parse(reply: string, twoParts: boolean): { before: string; after: string; pl: string } | null {
  const field = (name: string) => reply.match(new RegExp(`^\\s*${name}:\\s*(.+?)\\s*$`, "m"))?.[1];
  const clean = (t: string) => t.replace(/[*_"“”„]/g, "").replace(/\p{Extended_Pictographic}/gu, "").trim();
  const pl = clean(field("PL") ?? "");
  if (twoParts) {
    const before = field("EN1");
    const after = field("EN2");
    if (before && after) return { before: clean(before), after: clean(after), pl };
  }
  const whole = field("EN");
  // A two-part message answered in one part still works: the picture then changes as the line starts.
  return whole ? { before: "", after: clean(whole), pl } : null;
}

export async function teacherLine(
  teacher: TeacherLike,
  d: {
    before: { brief: string; fallback: string } | null;
    after: { brief: string; fallback: string };
    mustSay: string | null;
    mustNotSay: string | null;
  },
): Promise<Line> {
  try {
    const prompt = d.before ? `First: ${d.before.brief}\nThen: ${d.after.brief}` : d.after.brief;
    const line = parse(await teacher.ask(prompt), d.before !== null);
    if (!line || !line.after) throw new Error("reply was not in the expected format");
    const say = `${line.before} ${line.after}`;
    const words = ` ${normalize(say)} `;
    if (d.mustSay && !words.includes(` ${normalize(d.mustSay)} `)) {
      throw new Error(`reply left out the word "${d.mustSay}": ${say}`);
    }
    if (d.mustNotSay && new RegExp(`\\b${d.mustNotSay}`, "i").test(say)) {
      throw new Error(`reply gave away the word "${d.mustNotSay}": ${say}`);
    }
    return { ...line, fallback: false };
  } catch (e) {
    console.warn(`[claude] using the fallback line: ${(e as Error).message}`);
    return { before: d.before?.fallback ?? "", after: d.after.fallback, pl: "", fallback: true };
  }
}

/** One question, one answer, in a fresh process. Used outside lessons, where a second of start-up does not matter. */
export function askOnce(system: string, prompt: string, model: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      [
        "-p",
        "--model", model,
        "--tools", "",
        "--strict-mcp-config",
        "--setting-sources", "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--system-prompt", system,
        "--output-format", "json",
      ],
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`claude did not answer within ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => (clearTimeout(timer), reject(e)));
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out);
        if (code !== 0 || parsed.is_error || typeof parsed.result !== "string") throw new Error(String(parsed.result ?? err));
        resolve(parsed.result);
      } catch (e) {
        reject(new Error(`claude failed: ${(e as Error).message || err || out}`.slice(0, 400)));
      }
    });
    child.stdin.end(prompt);
  });
}
