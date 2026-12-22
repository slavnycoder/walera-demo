import { useEffect, useRef } from "react";
import { heat } from "./geometry.ts";

function Pipe({ d, kind }: { d: string; kind: "hot" | "steam" | "water" }) {
  return (
    <g className={`pipe ${kind}`}>
      <path d={d} className="wall" />
      <path d={d} className="inside" />
      <path d={d} className="flow" />
    </g>
  );
}

const PUMPS = 6;

/**
 * The circuit: flow and pumps run as fast as the station does, and stand still
 * without a link. A pump we have no data about is only a circle.
 */
export function Mimic({ power, pumps, moving }: { power: number; pumps: readonly boolean[]; moving: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const running = pumps.join();
  useEffect(() => {
    for (const animation of ref.current!.getAnimations({ subtree: true })) {
      const target = (animation.effect as KeyframeEffect).target as Element;
      const pump = target.getAttribute("data-pump");
      const speed = pump === null ? power : Number(pumps[Number(pump)]);
      animation.updatePlaybackRate(moving ? speed : 0);
    }
  }, [power, running, moving]);

  return (
    <svg ref={ref} className="mimic" viewBox="0 0 876 296" role="img" aria-label="Circuit of the station">
      <Pipe kind="hot" d="M118 102V48H238" />
      <Pipe kind="steam" d="M338 48H468V90" />
      <Pipe kind="steam" d="M398 48V182H468V194" />
      <Pipe kind="steam" d="M528 122H658V152" />
      <Pipe kind="steam" d="M528 228H618" />
      <Pipe kind="water" d="M698 242V274H118V232" />
      <rect x="80" y="104" width="76" height="126" className="box" style={{ fill: heat(power * 0.8) }} />
      <text x="118" y="174" className="light">Reactor</text>
      <rect x="240" y="28" width="96" height="40" rx="20" className="box drum" />
      <text x="288" y="54">Drum</text>
      <path d="M450 92L528 74V138L450 120z" className="box paper" />
      <text x="491" y="112">Turbine 1</text>
      <path d="M450 198L528 180V244L450 226z" className="box paper" />
      <text x="491" y="218">Turbine 2</text>
      <rect x="620" y="154" width="156" height="88" className="box condenser" />
      <text x="698" y="204">Condenser</text>
      {Array.from({ length: PUMPS }, (_, i) => (
        <g key={i} transform={`translate(${198 + i * 72} 274)`}>
          <circle r="15" className={`box pump ${pumps[i] === undefined ? "unknown" : pumps[i] ? "on" : ""}`} />
          {pumps[i] !== undefined && (
            <path className="rotor" data-pump={i} d="M-2-11h4V0h-4zM0-2L9.5 4 8 7.500-2 2zM0 2L-9.500 7.500-11 4-1-2z" />
          )}
        </g>
      ))}
    </svg>
  );
}
