/** Splits a line into sentences so the first one can be spoken while the rest is prepared. */
export function sentences(line: string): string[] {
  const parts = line.match(/[^.!?]+[.!?]+["')]*\s*|[^.!?]+$/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  if (parts.length === 0) return line.trim() ? [line.trim()] : [];
  // Very short pieces ("Wow!", "Fff...") sound choppy alone; join them to the next one.
  const out: string[] = [];
  let carry = "";
  for (const part of parts) {
    const piece = carry ? `${carry} ${part}` : part;
    if (piece.length < 14) carry = piece;
    else {
      out.push(piece);
      carry = "";
    }
  }
  if (carry) out.length ? (out[out.length - 1] += ` ${carry}`) : out.push(carry);
  return out;
}
