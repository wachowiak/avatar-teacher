// The hard-coded lesson for the first slice. Later this comes from the parent's form.

export interface Word {
  id: string;
  word: string;
  emoji: string;
  pl: string;
}

export const LESSON: { title: string; words: Word[] } = {
  title: "Animals",
  words: [
    { id: "cat", word: "cat", emoji: "🐱", pl: "kot" },
    { id: "dog", word: "dog", emoji: "🐶", pl: "pies" },
    { id: "fish", word: "fish", emoji: "🐟", pl: "ryba" },
    { id: "bird", word: "bird", emoji: "🐦", pl: "ptak" },
    { id: "horse", word: "horse", emoji: "🐴", pl: "koń" },
    { id: "frog", word: "frog", emoji: "🐸", pl: "żaba" },
  ],
};
