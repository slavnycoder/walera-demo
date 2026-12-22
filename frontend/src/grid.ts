/** Both units on one board, without a framework: one stream of a whole table. */
import { createStore, type Status } from "@walera/client";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "./room.css";
import "./teletype.css";
import "./grid.css";
import { DANGER, MAJOR_TICKS, NEEDLE, scaleNumbers, TICKS } from "./dial.ts";
import { needleAngle } from "./geometry.ts";
import { mountTeletype, tappedFetch } from "./teletype.ts";

interface Station {
  id: number;
  name: string;
  power: number; // 1 is nominal
  scram_until: Date | null;
}

// The nominal values of the hall's instruments, see DIALS in backend/plant/physics.py.
const THERMAL = 3100;
const THERMAL_MAX = 4000;
const GENERATORS = [494, 488];
const GENERATOR_MAX = 600;

const toGrid = (power: number) => GENERATORS.reduce((sum, nominal) => sum + Math.min(nominal * power, GENERATOR_MAX), 0);
const megawatts = (value: number) => `${Math.round(value)} MW`;

const byId = (id: string) => document.getElementById(id)!;

/** One unit's panel; returns the function that shows a row on it, or none. */
function mountUnit(id: number) {
  const panel = document.createElement("section");
  panel.className = "panel unit";
  // Constants only; what comes from the stream goes in as text.
  panel.innerHTML = `
    <h2>Unit ${id}</h2>
    <p class="window">No data</p>
    <figure class="dial">
      <svg viewBox="-61 -61 122 122" role="img">
        <circle r="61" class="bezel" /><circle r="54" class="paper" />
        <path class="danger" d="${DANGER}" /><path class="tick" d="${TICKS}" /><path class="tick major" d="${MAJOR_TICKS}" />
        ${scaleNumbers(0, THERMAL_MAX).map(({ x, y, text }) => `<text x="${x}" y="${y}">${text}</text>`).join("")}
        <text class="unit" y="41">MW</text>
      </svg>
      <svg viewBox="-61 -61 122 122" class="needle"><path d="${NEEDLE}" /><circle r="6" /></svg>
      <figcaption>Thermal power</figcaption>
    </figure>
    <p>To the grid <output class="clock"></output></p>
    <a href="${id === 1 ? "/" : `/${id}`}">Enter the hall</a>`;
  document.querySelector(".output")!.before(panel);
  const find = <E extends Element>(selector: string) => panel.querySelector<E>(selector)!;
  const [name, state, face] = [find("h2"), find(".window"), find("svg")];
  const [needle, output] = [find<SVGElement>(".needle"), find(".clock")];

  return (station: Station | undefined) => {
    const power = station?.power ?? 0;
    const scram = station?.scram_until != null && station.scram_until.getTime() > Date.now();
    if (station) name.textContent = station.name;
    state.textContent = station ? (scram ? "Scram" : "Running") : "No data";
    state.classList.toggle("on", station !== undefined);
    state.classList.toggle("critical", scram);
    face.ariaLabel = `${name.textContent}, thermal power: ${megawatts(THERMAL * power)}`;
    needle.style.transform = `rotate(${needleAngle(THERMAL * power, 0, THERMAL_MAX)}deg)`;
    output.textContent = megawatts(toGrid(power));
  };
}

const units = [1, 2].map((id) => ({ id: String(id), show: mountUnit(id) }));

function show(stations: ReadonlyMap<string, Station>) {
  for (const { id, show } of units) show(stations.get(id));
  byId("total").textContent = megawatts([...stations.values()].reduce((sum, { power }) => sum + toGrid(power), 0));
}

const LINK_TEXT: Record<Status["state"], string> = {
  connecting: "Connecting",
  live: "Live",
  stale: "Link lost, holding last values",
  stopped: "Not available",
};

function showLink(state: Status["state"]) {
  byId("link").textContent = LINK_TEXT[state];
  byId("reload").hidden = state !== "stopped";
  byId("total").classList.toggle("stale", state !== "live");
}

byId("reload").onclick = () => location.reload();
mountTeletype(byId("teletype"));
show(new Map());

// The session cookie first: Walera asks Django with it.
fetch("/api/session", { method: "POST" }).then(
  (response) => {
    if (!response.ok) return showLink("stopped");
    const store = createStore<{ stations: Station }>({
      url: location.origin,
      table: "stations",
      pk: "all",
      fetch: tappedFetch,
      tables: { stations: { parse: { id: Number, scram_until: (value) => new Date(value) } } },
    });
    store.subscribe(() => {
      const { status, tables } = store.getSnapshot();
      showLink(status.state);
      if (status.state !== "stale") show(tables.stations); // without a link the board stands still
    });
  },
  () => showLink("stopped"),
);
