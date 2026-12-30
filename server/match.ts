// Deciding whether what the child said is the expected word.
//
// Speech recognition is unreliable on a single short word from a young child:
// in a real lesson "cat" came back as "Cut", "dog" as "Duck" and "Dunk", "bird"
// as "Bert" and "frog" as "Frick". So the transcript is not compared letter by
// letter. Each word is reduced to how it roughly sounds, and the question asked
// is: of the words in this lesson, is the expected one the closest to what was
// heard, and is it close enough?

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ") // drop "[BLANK_AUDIO]", "(laughs)"
    .replace(/[^a-z' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/**
 * A rough "how it sounds" key: vowels dropped, and sounds that recognition
 * confuses (d/t, b/p, g/k, v/f, z/s) merged. cat and cut -> "kt", dog and duck
 * -> "tk", bird and bert -> "prt", frog and frick -> "frk".
 */
export function soundKey(word: string): string {
  const w = word
    .toLowerCase()
    .replace(/[^a-z]/g, "")
    .replace(/^kn/, "n")
    .replace(/^wr/, "r")
    .replace(/^wh/, "w")
    .replace(/sch|sh|tch|ch/g, "X")
    .replace(/ph/g, "f")
    .replace(/th/g, "t")
    .replace(/ck/g, "k")
    .replace(/gh/g, "")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/[cqg]/g, "k")
    .replace(/x/g, "ks")
    .replace(/j/g, "X")
    .replace(/d/g, "t")
    .replace(/b/g, "p")
    .replace(/v/g, "f")
    .replace(/z/g, "s");
  if (!w) return "";
  const head = /[aeiou]/.test(w[0]) ? "A" : w[0];
  const rest = w.slice(1).replace(/[aeiouyhw]/g, "");
  return (head + rest).replace(/(.)\1+/g, "$1");
}

interface Score {
  sound: number;
  spelling: number;
}

/** How close the nearest stretch of the transcript is to a word. Lower is closer. */
function closeness(tokens: string[], word: string): Score {
  const want = normalize(word);
  const key = soundKey(want);
  const size = want.split(" ").length;
  let best: Score = { sound: 99, spelling: 99 };
  for (let i = 0; i + size <= tokens.length; i++) {
    const piece = tokens.slice(i, i + size).join(" ").replace(/'s$/, "");
    const score = { sound: distance(soundKey(piece), key), spelling: distance(piece, want) };
    // "doggy", "birdie", "fishes": the word with a short ending is the word.
    if (piece.startsWith(want) && piece.length <= want.length + 3) score.sound = score.spelling = 0;
    if (score.sound < best.sound || (score.sound === best.sound && score.spelling < best.spelling)) best = score;
  }
  return best;
}

/**
 * strict: the child has to know the word (the final check).
 * loose: the child repeats the word after the teacher, so a near miss counts.
 * vocabulary: all the words of the lesson, the expected one included.
 */
export function saidWord(heard: string, target: string, mode: "strict" | "loose", vocabulary: string[]): boolean {
  const text = normalize(heard);
  if (!text || !normalize(target)) return false;
  const tokens = text.split(" ");
  const mine = closeness(tokens, target);
  const keyLength = soundKey(target).length;

  const limit = mode === "strict" ? (keyLength >= 4 ? 1 : 0) : keyLength >= 4 ? 2 : keyLength >= 2 ? 1 : 0;
  if (mine.sound > limit) return false;

  // Another word of the lesson fits what was heard better: the child said that one.
  for (const other of vocabulary) {
    if (normalize(other) === normalize(target)) continue;
    const theirs = closeness(tokens, other);
    if (theirs.sound < mine.sound || (theirs.sound === mine.sound && theirs.spelling < mine.spelling)) return false;
  }
  return true;
}
