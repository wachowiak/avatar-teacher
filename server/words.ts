export interface Word {
  /** Database id, as text. */
  id: string;
  word: string;
  /** A picture for the word, or null when no emoji shows it clearly. */
  emoji: string | null;
  pl: string;
}

/** A built-in lesson for `npm run smoke`, which runs without the database. */
export const DEMO_LESSON: { title: string; words: Word[] } = {
  title: "Animals",
  words: [
    { id: "cat", word: "cat", emoji: "🐱", pl: "kot" },
    { id: "dog", word: "dog", emoji: "🐶", pl: "pies" },
    { id: "fish", word: "fish", emoji: "🐟", pl: "ryba" },
    { id: "bird", word: "bird", emoji: "🐦", pl: "ptak" },
    { id: "horse", word: "horse", emoji: "🐴", pl: "koń" },
  ],
};
