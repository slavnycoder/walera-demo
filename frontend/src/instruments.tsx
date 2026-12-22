/** Instruments that only show. They redraw when their value changes. */
import { memo, useEffect, useRef } from "react";
import { heat, needleAngle, onDial, share } from "./geometry.ts";
import type { Tables } from "./walera.ts";

type Scale = Pick<Tables["sensors"], "name" | "unit" | "min" | "max">;

const TICKS = Array.from({ length: 41 }, (_, i) => i);
const lines = (ticks: number[], length: number) =>
  ticks.map((i) => `M${onDial(i / 40, 51)}L${onDial(i / 40, 51 - length)}`).join("");
const MINOR = lines(TICKS.filter((i) => i % 5), 5);
const MIDDLE = lines(TICKS.filter((i) => i % 5 === 0 && i % 10), 9);
const MAJOR = lines(TICKS.filter((i) => i % 10 === 0), 13);

const Face = memo(function Face({ unit, min, max }: Omit<Scale, "name">) {
  return (
    <>
      <circle r="61" className="bezel" />
      <circle r="54" className="paper" />
      <path className="danger" d={`M${onDial(0.9, 48)}A48 48 0 0 1 ${onDial(1, 48)}`} />
      <path className="tick" d={MINOR + MIDDLE} />
      <path className="tick major" d={MAJOR} />
      {[0, 0.25, 0.5, 0.75, 1].map((at) => {
        const [x, y] = onDial(at, 28);
        return <text key={at} x={x} y={y + 4}>{+(min + (max - min) * at).toFixed(1)}</text>;
      })}
      <text className="unit" y="41">{unit}</text>
    </>
  );
});

export const Dial = memo(function Dial({ name, unit, min, max, value }: Scale & { value: number }) {
  return (
    <figure className="dial">
      <svg viewBox="-61 -61 122 122" role="img" aria-label={`${name}: ${value} ${unit}`}>
        <Face unit={unit} min={min} max={max} />
      </svg>
      {/* Its own layer: the browser then turns it without repainting the face. */}
      <svg viewBox="-61 -61 122 122" className="needle" style={{ transform: `rotate(${needleAngle(value, min, max)}deg)` }}>
        <path d="M-3 14L-.8-45H.8L3 14z" />
        <circle r="6" />
      </svg>
      <figcaption>{name}</figcaption>
    </figure>
  );
});

export const EdgeMeter = memo(function EdgeMeter({ name, min, max, value }: Scale & { value: number }) {
  return (
    <div className="edge" role="img" aria-label={`${name}: ${value}`} title={`${name}: ${value}`}>
      <i style={{ transform: `translateY(${(1 - share(value, min, max)) * 10.4}rem)` }} />
      <span>{name}</span>
    </div>
  );
});

/** A canvas in design units, sharp at any size of the room. */
function useCanvas(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const paint = () => {
      const scale = (canvas.clientWidth / width) * devicePixelRatio;
      const size = [Math.round(width * scale), Math.round(height * scale)] as const;
      if (canvas.width !== size[0] || canvas.height !== size[1]) [canvas.width, canvas.height] = size;
      const context = canvas.getContext("2d")!;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      draw(context);
    };
    paint();
    addEventListener("resize", paint);
    return () => removeEventListener("resize", paint);
  });
  return ref;
}

const CELL = 17.8;

export function Core({ channels }: { channels: readonly Tables["channels"][] }) {
  const ref = useCanvas(424, 424, (context) => {
    context.fillStyle = "#22282a";
    context.beginPath();
    context.arc(212, 212, 212, 0, 2 * Math.PI);
    context.fill();
    for (const { x, y, is_rod, value } of channels) {
      context.fillStyle = is_rod ? "#d9d3ba" : heat(value);
      context.fillRect(212 + (x - 11.5) * CELL + 1, 212 + (y - 11.5) * CELL + 1, CELL - 2, CELL - 2);
    }
  });
  return <canvas ref={ref} className="core" role="img" aria-label={`Core, ${channels.length} channels`} />;
}

const PAPER_SECONDS = 300;

interface RecorderProps {
  caption: string;
  samples: readonly Tables["samples"][];
  pen: "power" | "flow" | "pressure";
  min: number;
  max: number;
}

export function Recorder({ caption, samples, pen, min, max }: RecorderProps) {
  const ref = useCanvas(406, 74, (context) => {
    const now = (samples.at(-1)?.at.getTime() ?? 0) / 1000;
    const x = (seconds: number) => 390 - ((now - seconds) / PAPER_SECONDS) * 390;
    const y = (value: number) => 70 - share(value, min, max) * 66;
    context.fillStyle = "#dcd3b4";
    for (let line = now - (now % 20); line > now - PAPER_SECONDS; line -= 20) context.fillRect(x(line), 0, 1, 74);
    context.beginPath();
    for (const sample of samples) context.lineTo(x(sample.at.getTime() / 1000), y(sample[pen]));
    context.strokeStyle = "#b32d1b";
    context.lineWidth = 2;
    context.lineJoin = "round";
    context.stroke();
    const last = samples.at(-1);
    if (!last) return;
    context.fillStyle = "#22282a";
    context.beginPath();
    context.moveTo(406, y(last[pen]) - 6);
    context.lineTo(391, y(last[pen]));
    context.lineTo(406, y(last[pen]) + 6);
    context.fill();
  });
  return (
    <figure className="recorder">
      <canvas ref={ref} role="img" aria-label={`${caption}, last five minutes`} />
      <figcaption>{caption}</figcaption>
    </figure>
  );
}
