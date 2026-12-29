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
Each message tells you what just happened in the lesson and what to do next. Write exactly what Pip says out loud, now, in this one turn.

Rules:
- English only, very simple words, short sentences. At most 18 words in total; shorter is better.
- Do only what the message asks for this turn. Never script the child's replies or later turns.
- Warm, playful, encouraging. Vary your praise. A tiny joke or a fox sound now and then is welcome.
- If told not to say a word, do not say it in any form.
- Plain spoken text only: no emojis, no stage directions, no quotation marks, no lists.

Reply in exactly this format and nothing else:
EN: <what Pip says in English>
PL: <the same line in natural Polish, for subtitles; keep the English word being taught in English>`;

export interface Line {
  say: string;
  pl: string;
  fallback: boolean;
}

/** A conversation with Claude that lasts for one lesson. */
export class Teacher {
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

function parse(reply: string): { say: string; pl: string } | null {
  const en = reply.match(/^\s*EN:\s*(.+?)\s*$/m)?.[1];
  const pl = reply.match(/^\s*PL:\s*(.+?)\s*$/m)?.[1];
  if (!en) return null;
  const clean = (t: string) => t.replace(/[*_"“”„]/g, "").replace(/\p{Extended_Pictographic}/gu, "").trim();
  return { say: clean(en), pl: clean(pl ?? "") };
}

export async function teacherLine(
  teacher: Teacher,
  d: { brief: string; fallback: string; mustSay: string | null; mustNotSay: string | null },
): Promise<Line> {
  try {
    const line = parse(await teacher.ask(d.brief));
    if (!line || !line.say) throw new Error("reply was not in the EN/PL format");
    const words = ` ${normalize(line.say)} `;
    if (d.mustSay && !words.includes(` ${normalize(d.mustSay)} `)) {
      throw new Error(`reply left out the word "${d.mustSay}": ${line.say}`);
    }
    if (d.mustNotSay && new RegExp(`\\b${d.mustNotSay}`, "i").test(line.say)) {
      throw new Error(`reply gave away the word "${d.mustNotSay}": ${line.say}`);
    }
    return { ...line, fallback: false };
  } catch (e) {
    console.warn(`[claude] using the fallback line: ${(e as Error).message}`);
    return { say: d.fallback, pl: "", fallback: true };
  }
}
