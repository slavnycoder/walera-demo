export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Where a value is on its scale, 0 to 1. */
export const share = (value: number, min: number, max: number) => clamp((value - min) / (max - min), 0, 1);

const SWEEP = 270; // degrees; the gap is at the bottom

/** The needle's rotation in degrees, 0 pointing up. */
export const needleAngle = (value: number, min: number, max: number) => share(value, min, max) * SWEEP - SWEEP / 2;

/** A point on a dial: `at` from 0 to 1 along the scale. */
export function onDial(at: number, radius: number): [number, number] {
  const angle = ((at * SWEEP - SWEEP / 2 - 90) * Math.PI) / 180;
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

const HEAT = [[52, 74, 66], [104, 140, 92], [222, 190, 92], [212, 98, 44]] as const;

/** Colour of a core channel, from cold green to hot orange. */
export function heat(value: number): string {
  const at = clamp(value, 0, 1) * (HEAT.length - 1);
  const step = Math.min(Math.floor(at), HEAT.length - 2);
  const mix = HEAT[step]!.map((from, i) => Math.round(from + (HEAT[step + 1]![i]! - from) * (at - step)));
  return `rgb(${mix.join(" ")})`;
}
