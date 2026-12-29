// Deciding whether what the child said contains the expected word.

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
 * strict: used when the child has to know the word (the check).
 * loose: used when the child repeats a word after the teacher, where transcription
 * of a young child is often slightly off and a near miss should still count.
 */
export function saidWord(heard: string, target: string, mode: "strict" | "loose"): boolean {
  const text = normalize(heard);
  const want = normalize(target);
  if (!text || !want) return false;
  if (` ${text} `.includes(` ${want} `)) return true;

  const allowed =
    mode === "strict" ? (want.length <= 3 ? 0 : 1) : want.length <= 3 ? 1 : 2;
  const size = want.split(" ").length;
  const tokens = text.split(" ");
  for (let i = 0; i + size <= tokens.length; i++) {
    const piece = tokens.slice(i, i + size).join(" ").replace(/'s$/, "");
    const plural = piece.endsWith("s") ? piece.slice(0, -1) : piece;
    if (distance(piece, want) <= allowed || plural === want) return true;
    // "doggy", "birdie", "fishes": the word with a short ending still counts.
    if (piece.startsWith(want) && piece.length <= want.length + 3) return true;
  }
  return false;
}
