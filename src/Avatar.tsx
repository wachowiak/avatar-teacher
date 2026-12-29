import { useEffect, useState } from "react";
import type { Expression } from "../shared/types.ts";

// Pip the fox, drawn in code for the first slice. The mouth has four shapes that
// follow the loudness of the voice; eyes and brows change with the expression.

const MOUTHS = [
  // closed smile
  <path key="0" d="M 86 138 Q 100 150 114 138" fill="none" stroke="#3b2314" strokeWidth="4" strokeLinecap="round" />,
  // slightly open
  <ellipse key="1" cx="100" cy="142" rx="10" ry="5" fill="#5a1f1f" stroke="#3b2314" strokeWidth="3" />,
  // open
  <g key="2">
    <ellipse cx="100" cy="144" rx="13" ry="10" fill="#5a1f1f" stroke="#3b2314" strokeWidth="3" />
    <ellipse cx="100" cy="150" rx="7" ry="4" fill="#f08a8a" />
  </g>,
  // wide open
  <g key="3">
    <ellipse cx="100" cy="146" rx="17" ry="15" fill="#5a1f1f" stroke="#3b2314" strokeWidth="3" />
    <ellipse cx="100" cy="154" rx="10" ry="6" fill="#f08a8a" />
  </g>,
];

function Eyes({ expression, blink }: { expression: Expression; blink: boolean }) {
  if (blink) {
    return (
      <g stroke="#3b2314" strokeWidth="4" strokeLinecap="round">
        <path d="M 62 100 h 18" />
        <path d="M 120 100 h 18" />
      </g>
    );
  }
  if (expression === "happy" || expression === "cheer") {
    return (
      <g fill="none" stroke="#3b2314" strokeWidth="5" strokeLinecap="round">
        <path d="M 61 104 Q 71 90 81 104" />
        <path d="M 119 104 Q 129 90 139 104" />
      </g>
    );
  }
  const look = expression === "thinking" ? { dx: 3, dy: -4 } : { dx: 0, dy: 0 };
  return (
    <g>
      {[71, 129].map((cx) => (
        <g key={cx}>
          <ellipse cx={cx} cy="100" rx="10" ry="12" fill="#fff" stroke="#3b2314" strokeWidth="3" />
          <circle cx={cx + look.dx} cy={100 + look.dy} r="5.5" fill="#3b2314" />
          <circle cx={cx + look.dx + 2} cy={98 + look.dy} r="1.8" fill="#fff" />
        </g>
      ))}
      {expression === "thinking" && (
        <g stroke="#3b2314" strokeWidth="4" strokeLinecap="round">
          <path d="M 60 82 L 80 78" />
          <path d="M 120 76 L 140 84" />
        </g>
      )}
    </g>
  );
}

export function Avatar({ mouth, expression }: { mouth: number; expression: Expression }) {
  const [blink, setBlink] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        setBlink(true);
        setTimeout(() => setBlink(false), 140);
        schedule();
      }, 2200 + Math.random() * 2800);
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);

  return (
    <svg viewBox="0 0 200 200" className={`avatar avatar-${expression}`} role="img" aria-label="Pip the fox">
      {/* ears */}
      <path d="M 38 78 L 30 14 L 84 50 Z" fill="#e8742a" stroke="#3b2314" strokeWidth="4" strokeLinejoin="round" />
      <path d="M 162 78 L 170 14 L 116 50 Z" fill="#e8742a" stroke="#3b2314" strokeWidth="4" strokeLinejoin="round" />
      <path d="M 44 62 L 40 30 L 68 50 Z" fill="#3b2314" />
      <path d="M 156 62 L 160 30 L 132 50 Z" fill="#3b2314" />
      {/* head */}
      <path
        d="M 100 40 C 150 40 180 70 178 104 C 176 140 138 178 100 180 C 62 178 24 140 22 104 C 20 70 50 40 100 40 Z"
        fill="#f28a3a"
        stroke="#3b2314"
        strokeWidth="4"
      />
      {/* white cheeks and muzzle */}
      <path
        d="M 24 112 C 50 112 76 116 100 130 C 124 116 150 112 176 112 C 170 146 136 176 100 178 C 64 176 30 146 24 112 Z"
        fill="#fff7ec"
      />
      {(expression === "happy" || expression === "cheer") && (
        <g fill="#ffb3a0" opacity="0.8">
          <ellipse cx="52" cy="124" rx="10" ry="6" />
          <ellipse cx="148" cy="124" rx="10" ry="6" />
        </g>
      )}
      <Eyes expression={expression} blink={blink} />
      {/* nose */}
      <path d="M 90 122 Q 100 116 110 122 Q 106 132 100 133 Q 94 132 90 122 Z" fill="#3b2314" />
      {MOUTHS[mouth] ?? MOUTHS[0]}
    </svg>
  );
}
