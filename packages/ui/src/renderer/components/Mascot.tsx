import { useEffect, useRef, type JSX } from 'react';

/** Five round lobes around a centre, the shape picked on the redesign board. */
const LOBES: readonly { cx: number; cy: number; r: number }[] = [
  -90, -18, 54, 126, 198,
].map((deg, i) => {
  const a = (deg * Math.PI) / 180;
  return { cx: 100 + 40 * Math.cos(a), cy: 100 + 40 * Math.sin(a), r: i === 0 ? 35 : 33 };
});

/*
 * Eye placement from the board: 85% size, 32 apart, nudged 2 right and 11 up,
 * tilted -9°. Kept as plain numbers so the drawing is the whole truth.
 */
const EYE_SCALE = 0.85;
const EYE_GAP = 32;
const EYE_DX = 2;
const EYE_DY = -11;
const EYE_TILT = -9;

/**
 * The dashboard mascot.
 *
 * Moves the way the Site Guard mascot does and nothing more: a slow float, a
 * blink, and eyes that follow the pointer. All of it is CSS except the eye
 * follow, which writes one transform straight to the element — no React state,
 * so moving the mouse never re-renders the dashboard.
 */
export function Mascot(): JSX.Element {
  const svgRef = useRef<SVGSVGElement>(null);
  const eyesRef = useRef<SVGGElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    const eyes = eyesRef.current;
    if (svg === null || eyes === null) return undefined;
    const move = (e: PointerEvent): void => {
      const box = svg.getBoundingClientRect();
      const dx = e.clientX - (box.left + box.width / 2);
      const dy = e.clientY - (box.top + box.height / 2);
      const dist = Math.hypot(dx, dy) || 1;
      const pull = Math.min(1, dist / 280);
      eyes.style.transform = `translate(${((dx / dist) * 7 * pull).toFixed(2)}px, ${((dy / dist) * 6 * pull).toFixed(2)}px)`;
    };
    const reset = (): void => {
      eyes.style.transform = '';
    };
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerleave', reset);
    return () => {
      window.removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', reset);
    };
  }, []);

  const half = EYE_GAP / 2 - 12;
  return (
    <div className="mascot-stage" aria-hidden="true">
      <svg ref={svgRef} className="mascot-svg" viewBox="0 0 200 200">
        <defs>
          <radialGradient
            id="mascot-fur"
            gradientUnits="userSpaceOnUse"
            cx="76"
            cy="56"
            r="150"
          >
            <stop offset="0" stopColor="color-mix(in srgb, var(--mine-cat), #fff 60%)" />
            <stop offset="0.5" stopColor="var(--mine-cat)" />
            <stop
              offset="1"
              stopColor="color-mix(in srgb, var(--mine-cat), #3a2418 32%)"
            />
          </radialGradient>
        </defs>
        <ellipse
          className="mascot-ground"
          cx="100"
          cy="186"
          rx="58"
          ry="8"
          fill="#000"
          opacity="0.35"
        />
        <g className="mascot-body">
          {LOBES.map((l) => (
            <circle
              key={`${String(l.cx)}-${String(l.cy)}`}
              cx={l.cx}
              cy={l.cy}
              r={l.r}
              fill="url(#mascot-fur)"
            />
          ))}
          <circle cx="100" cy="100" r="44" fill="url(#mascot-fur)" />
          <g ref={eyesRef} className="mascot-eyes">
            <g
              transform={`translate(${String(EYE_DX)} ${String(EYE_DY)}) translate(100 98) scale(${String(EYE_SCALE)}) translate(-100 -98)`}
            >
              <g
                transform={`translate(${String(-half)} 0) rotate(${String(EYE_TILT)} 88 98)`}
              >
                <rect
                  className="mascot-eye"
                  x="80"
                  y="80"
                  width="16"
                  height="36"
                  rx="8"
                  fill="#15120e"
                />
              </g>
              <g
                transform={`translate(${String(half)} 0) rotate(${String(EYE_TILT)} 112 98)`}
              >
                <rect
                  className="mascot-eye"
                  x="104"
                  y="80"
                  width="16"
                  height="36"
                  rx="8"
                  fill="#15120e"
                />
              </g>
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}

/**
 * The mascot as a still mark, for small places (the focus dial when the time
 * is hidden). Same shape and eyes, a gentle float, no pointer tracking.
 */
export function MascotMark({ size = 96 }: { size?: number }): JSX.Element {
  const half = EYE_GAP / 2 - 12;
  return (
    <svg
      className="mascot-mark"
      width={size}
      height={size}
      viewBox="0 0 200 200"
      aria-hidden="true"
    >
      <defs>
        <radialGradient
          id="mascot-mark-fur"
          gradientUnits="userSpaceOnUse"
          cx="76"
          cy="56"
          r="150"
        >
          <stop offset="0" stopColor="color-mix(in srgb, var(--mine-cat), #fff 60%)" />
          <stop offset="0.5" stopColor="var(--mine-cat)" />
          <stop offset="1" stopColor="color-mix(in srgb, var(--mine-cat), #3a2418 32%)" />
        </radialGradient>
      </defs>
      <g className="mascot-body">
        {LOBES.map((l) => (
          <circle
            key={`${String(l.cx)}-${String(l.cy)}`}
            cx={l.cx}
            cy={l.cy}
            r={l.r}
            fill="url(#mascot-mark-fur)"
          />
        ))}
        <circle cx="100" cy="100" r="44" fill="url(#mascot-mark-fur)" />
        <g
          transform={`translate(${String(EYE_DX)} ${String(EYE_DY)}) translate(100 98) scale(${String(EYE_SCALE)}) translate(-100 -98)`}
        >
          <g
            transform={`translate(${String(-half)} 0) rotate(${String(EYE_TILT)} 88 98)`}
          >
            <rect
              className="mascot-eye"
              x="80"
              y="80"
              width="16"
              height="36"
              rx="8"
              fill="#15120e"
            />
          </g>
          <g
            transform={`translate(${String(half)} 0) rotate(${String(EYE_TILT)} 112 98)`}
          >
            <rect
              className="mascot-eye"
              x="104"
              y="80"
              width="16"
              height="36"
              rx="8"
              fill="#15120e"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}
