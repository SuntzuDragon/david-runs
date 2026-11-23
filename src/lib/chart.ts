export interface Label {
  x: number;
  y: number;
  text: string;
  /** Horizontal anchor, as in SVG text-anchor. */
  anchor?: 'start' | 'middle' | 'end';
  class?: string;
}

/** Round to 0.1 for path data: invisible at any size, a third of the bytes. */
export const r1 = (v: number) => Math.round(v * 10) / 10;

/** A dot as a zero-length round-capped stroke; it stays round when stretched. */
export const dot = (x: number, y: number) => `M${r1(x)} ${r1(y)}h0`;

/** Horizontal gridlines with their values sitting on top at the left edge. */
export function yGrid(
  ticks: number[],
  y: (v: number) => number,
  W: number,
  fmt: (v: number) => string,
): { path: string; labels: Label[] } {
  return {
    path: ticks.map((t) => `M0 ${r1(y(t))}H${W}`).join(''),
    labels: ticks.map((t) => ({ x: 0, y: y(t), text: fmt(t), class: 'ytick' })),
  };
}
