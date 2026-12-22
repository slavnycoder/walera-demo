/** What the hand can move: a lever for control rods, a knob for a pump. */
import { useEffect, useRef, useState, type PointerEvent } from "react";

const calm = matchMedia("(prefers-reduced-motion: reduce)");

interface HandleProps {
  label: string;
  value: number;
  /** The server has not answered yet. */
  pending: boolean;
  disabled: boolean;
  onMove(value: number): void;
}

/** A native slider: dragging, touch and the keyboard come with it. */
export function Lever({ label, value, pending, disabled, onMove }: HandleProps) {
  const ref = useRef<HTMLInputElement>(null);
  const held = useRef(false);
  const [shown, setShown] = useState(value);
  const [released, setReleased] = useState(0);

  // The element's own `change` fires once, on release; React's onChange fires on every step.
  const move = useRef(onMove);
  move.current = onMove;
  useEffect(() => {
    const input = ref.current!;
    const release = () => {
      held.current = false;
      move.current(input.valueAsNumber);
    };
    input.addEventListener("change", release);
    return () => input.removeEventListener("change", release);
  }, []);

  // Nobody holds it: slide to the real value. A refused lever goes back this way,
  // also when the answer came while it was held.
  useEffect(() => {
    if (held.current) return;
    const input = ref.current!;
    setShown(value);
    const from = input.valueAsNumber;
    if (calm.matches || from === value) {
      input.valueAsNumber = value;
      return;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function slide(now) {
      const part = Math.min(1, (now - start) / 180);
      if (held.current) return;
      input.valueAsNumber = from + (value - from) * part;
      if (part < 1) frame = requestAnimationFrame(slide);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, released]);

  return (
    <label className={pending ? "lever pending" : "lever"}>
      <input
        ref={ref}
        type="range"
        min={0}
        max={100}
        step={1}
        defaultValue={value}
        disabled={disabled}
        aria-label={label}
        onInput={(event) => {
          held.current = true;
          setShown(event.currentTarget.valueAsNumber);
        }}
        onPointerDown={() => {
          held.current = true;
          const letGo = new AbortController();
          const release = () => {
            letGo.abort();
            held.current = false;
            setReleased((times) => times + 1); // without a move there is no `change`
          };
          addEventListener("pointerup", release, letGo); // on the window: the hand may be anywhere
          addEventListener("pointercancel", release, letGo);
        }}
      />
      <b>{label}</b>
      <span>{shown} %</span>
    </label>
  );
}

const ON = 40; // degrees

export function Knob({ label, value, pending, disabled, onMove }: HandleProps) {
  const on = value === 1;
  const [turn, setTurn] = useState<number | null>(null); // while the hand holds it
  const start = useRef([0, 0] as [number, number]);
  const moved = useRef(false);

  function angle(event: PointerEvent<HTMLButtonElement>): number {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left - box.width / 2;
    const y = box.top + box.height / 2 - event.clientY;
    return Math.max(-60, Math.min(60, (Math.atan2(x, Math.max(y, 1)) * 180) / Math.PI));
  }

  function moveTo(next: boolean) {
    if (next !== on) onMove(Number(next));
  }

  return (
    <div className={pending ? "knob pending" : "knob"}>
      <i className={on ? "lamp on" : "lamp"} />
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = [event.clientX, event.clientY];
          moved.current = false;
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          moved.current ||= Math.hypot(event.clientX - start.current[0], event.clientY - start.current[1]) > 4;
          if (moved.current) setTurn(angle(event));
        }}
        onPointerUp={(event) => {
          if (moved.current) moveTo(angle(event) > 0);
        }}
        onLostPointerCapture={() => setTurn(null)}
        onClick={(event) => {
          if (event.detail > 0 && moved.current) return; // the end of a drag, already done
          moveTo(!on);
        }}
        style={{ transform: `rotate(${turn ?? (on ? ON : -ON)}deg)`, transition: turn === null ? undefined : "none" }}
      />
      <b>{label}</b>
      <span>{on ? "Running" : "Stopped"}</span>
    </div>
  );
}
