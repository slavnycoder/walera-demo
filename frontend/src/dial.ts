/** How a round instrument looks, for React and for plain SVG alike. Drawn around 0, 0 with a radius of 61. */
import { onDial } from "./geometry.ts";

const STEPS = Array.from({ length: 41 }, (_, i) => i);
const ticks = (steps: number[], length: number) =>
  steps.map((i) => `M${onDial(i / 40, 51)}L${onDial(i / 40, 51 - length)}`).join("");

export const TICKS = ticks(STEPS.filter((i) => i % 5), 5) + ticks(STEPS.filter((i) => i % 5 === 0 && i % 10), 9);
export const MAJOR_TICKS = ticks(STEPS.filter((i) => i % 10 === 0), 13);
export const DANGER = `M${onDial(0.9, 48)}A48 48 0 0 1 ${onDial(1, 48)}`;
export const NEEDLE = "M-3 14L-.8-45H.8L3 14z";

/** The five numbers of the scale and their places. */
export const scaleNumbers = (min: number, max: number) =>
  [0, 0.25, 0.5, 0.75, 1].map((at) => {
    const [x, y] = onDial(at, 28);
    return { x, y: y + 4, text: String(+(min + (max - min) * at).toFixed(1)) };
  });
