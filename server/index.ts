// Starts the real server: the API from app.ts with Claude, the voice and the
// speech models plugged in.

import type { Clips } from "../shared/types.ts";
import { createApp } from "./app.ts";
import { Teacher } from "./claude.ts";
import { hear } from "./hear.ts";
import { propose } from "./propose.ts";
import { warmStt } from "./stt.ts";
import { speak } from "./tts.ts";

const PORT = Number(process.env.PORT ?? 3001);
// Only this computer can reach the server unless HOST says otherwise.
const HOST = process.env.HOST ?? "127.0.0.1";
const PARENT_PIN = process.env.PARENT_PIN ?? "";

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

const { app } = createApp(
  { newTeacher: () => new Teacher(), speak, hear, propose, clips: loadClips },
  {
    parentPin: PARENT_PIN,
    allowedHosts: (process.env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
  },
);

app.listen(PORT, HOST, () => {
  console.log(`Server on http://${HOST}:${PORT}. Loading the voice and speech models (first run downloads them)...`);
  if (!PARENT_PIN) console.log("The parent page is open to anyone who can reach this server. Set PARENT_PIN to protect it.");
  const t0 = performance.now();
  // Speaking and listening once makes the first real turn as fast as the later ones.
  Promise.all([loadClips(), warmStt()]).then(
    () => console.log(`Models ready after ${Math.round((performance.now() - t0) / 1000)} s.`),
    (e) => console.error("Could not load the models:", e),
  );
});
