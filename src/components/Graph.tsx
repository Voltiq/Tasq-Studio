import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface Line {
  values: ArrayLike<number>;
  /** A CSS colour or var(--token). */
  color: string;
  fill?: boolean;
  dashed?: boolean;
}

/** Reads a CSS colour (resolving var(--x)) against the document, cached until the theme or accent changes. */
const resolved = new Map<string, string>();
let resolvedFor = "";
function resolve(color: string): string {
  const key = `${document.documentElement.dataset.theme}|${document.documentElement.style.getPropertyValue("--accent")}`;
  if (key !== resolvedFor) {
    resolved.clear();
    resolvedFor = key;
  }
  let c = resolved.get(color);
  if (!c) {
    const probe = document.createElement("span");
    probe.style.color = color;
    probe.style.display = "none";
    document.body.appendChild(probe);
    c = getComputedStyle(probe).color;
    probe.remove();
    resolved.set(color, c);
  }
  return c;
}

function withAlpha(rgb: string, a: number): string {
  const m = rgb.match(/rgba?\(([^)]+)\)/);
  if (!m) return rgb;
  const [r, g, b] = m[1].split(/[ ,/]+/).filter(Boolean);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * A live line graph on a canvas, as Task Manager draws them: newest on the
 * right, a faint grid, filled area under the first line. `points` is how many
 * samples the width holds; fewer values start part-way across.
 */
export function Graph({
  lines,
  max,
  points,
  grid = true,
  className,
  label,
  version,
}: {
  lines: Line[];
  max: number;
  points: number;
  grid?: boolean;
  className?: string;
  label?: string;
  /** Anything that changes when the data does (the store version). */
  version?: unknown;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !size.w || !size.h) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.w * dpr);
    const h = Math.round(size.h * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const W = size.w;
    const H = size.h;

    if (grid) {
      ctx.strokeStyle = resolve("var(--line)");
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < 4; i++) {
        const y = Math.round((H * i) / 4) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
      }
      for (let i = 1; i < 6; i++) {
        const x = Math.round((W * i) / 6) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
      }
      ctx.stroke();
    }

    const top = Math.max(max, 1e-9);
    const step = W / Math.max(1, points - 1);
    lines.forEach((line, li) => {
      const n = Math.min(line.values.length, points);
      if (n < 1) return;
      const start = line.values.length - n;
      const color = resolve(line.color);
      const xAt = (i: number) => W - (n - 1 - i) * step;
      const yAt = (i: number) => H - Math.min(1, Math.max(0, line.values[start + i] / top)) * (H - 2) - 1;
      ctx.beginPath();
      ctx.moveTo(xAt(0), yAt(0));
      for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(i));
      if (line.fill ?? li === 0) {
        ctx.save();
        ctx.lineTo(xAt(n - 1), H);
        ctx.lineTo(xAt(0), H);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, withAlpha(color, 0.32));
        g.addColorStop(1, withAlpha(color, 0.04));
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        ctx.moveTo(xAt(0), yAt(0));
        for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(i));
      }
      ctx.setLineDash(line.dashed ? [4, 3] : []);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.setLineDash([]);
    });
  });

  // `version` only forces the redraw effect above to run; it isn't drawn.
  void version;
  return <canvas ref={ref} className={className ?? "graph"} role="img" aria-label={label} />;
}
