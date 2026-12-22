import { useEffect, useState } from "react";
import { useLiveQuery } from "@tanstack/react-db";
import { Knob, Lever } from "./Handles.tsx";
import { Core, Dial, EdgeMeter, Recorder } from "./instruments.tsx";
import { Mimic } from "./Mimic.tsx";
import { post, Refused, scram, setPump, setRods } from "./operations.ts";
import { alarms, channels, controls, events, samples, sensors, stations, useStation, type Link } from "./walera.ts";

const LINK_TEXT: Record<Exclude<Link, "live">, string> = {
  connecting: "Connecting",
  lost: "Link lost, holding last values",
  refused: "Not available",
};

interface Changing {
  subscribeChanges(callback: (changes: readonly unknown[]) => void): { unsubscribe(): void };
}
const OTHERS: Changing[] = [sensors, channels, controls, alarms, events, samples];

/** What really arrives: transactions and rows in the last second. */
function useRate() {
  const [rate, setRate] = useState({ updates: 0, rows: 0 });
  useEffect(() => {
    let updates = 0;
    let rows = 0;
    const count = (changes: readonly unknown[]) => void (rows += changes.length);
    const subscriptions = [
      stations.subscribeChanges((changes) => {
        updates++;
        count(changes);
      }),
      ...OTHERS.map((collection) => collection.subscribeChanges(count)),
    ];
    const timer = setInterval(() => {
      setRate({ updates, rows });
      updates = rows = 0;
    }, 1000);
    return () => {
      clearInterval(timer);
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  }, []);
  return rate;
}

function Plate({ link, name }: { link: Link; name: string }) {
  const { updates, rows } = useRate();
  const { data } = useLiveQuery((q) => q.from({ s: samples }).orderBy(({ s }) => s.id, "desc").limit(1));
  return (
    <section className="panel plate">
      <div>
        <h1>{name}</h1>
        {link === "live" ? (
          <p>Live, {updates} updates, {rows} rows per second</p>
        ) : (
          <p role="status">
            {LINK_TEXT[link]} {link === "refused" && <button onClick={() => location.reload()}>Reload</button>}
          </p>
        )}
      </div>
      <time className={link === "live" ? "clock" : "clock stale"}>{data[0]?.at.toTimeString().slice(0, 8) ?? "--:--:--"}</time>
    </section>
  );
}

function Annunciator({ link }: { link: Link }) {
  const { data } = useLiveQuery((q) => q.from({ a: alarms }).orderBy(({ a }) => a.position));
  return (
    <section className="panel annunciator" aria-label="Alarms">
      {data.map(({ id, name, is_critical, is_on }) => {
        // The server cannot tell us that we do not hear it.
        const on = name === "Link lost" ? link === "lost" : is_on;
        return <div key={id} className={`window${on ? " on" : ""}${is_critical ? " critical" : ""}`}>{name}</div>;
      })}
    </section>
  );
}

function CorePanel() {
  const { data } = useLiveQuery(channels);
  const rods = useLiveQuery((q) => q.from({ c: controls }).orderBy(({ c }) => c.number)).data.filter((c) => c.kind === "rods");
  return (
    <section className="panel core-panel">
      <Core channels={data} />
      <h2>Core, power by channel</h2>
      <div className="rods" role="img" aria-label="Control rods in the core">
        {rods.length > 0 &&
          Array.from({ length: 24 }, (_, i) => (
            <i key={i}><b style={{ transform: `scaleY(${1 - rods[i % rods.length]!.value / 100})` }} /></i>
          ))}
      </div>
      <h2>Control rods, how deep they are</h2>
    </section>
  );
}

function Meters({ kind }: { kind: "dial" | "edge" }) {
  const { data } = useLiveQuery((q) => q.from({ s: sensors }).orderBy(({ s }) => s.id));
  const Meter = kind === "dial" ? Dial : EdgeMeter;
  return (
    <section className={`panel ${kind}s`}>
      {data
        .filter((sensor) => sensor.kind === kind)
        .map(({ id, name, unit, min, max, value }) => (
          <Meter key={id} name={name} unit={unit} min={min} max={max} value={value} />
        ))}
    </section>
  );
}

function Recorders() {
  const { data } = useLiveQuery((q) => q.from({ s: samples }).orderBy(({ s }) => s.id));
  return (
    <section className="panel recorders">
      <Recorder caption="Thermal power, 0 to 4000 MW" samples={data} pen="power" min={0} max={4000} />
      <Recorder caption="Core flow, 0 to 60 t/h ×1000" samples={data} pen="flow" min={0} max={60} />
      <Recorder caption="Drum pressure, 0 to 100 bar" samples={data} pen="pressure" min={0} max={100} />
    </section>
  );
}

function useControls(kind: "rods" | "pump") {
  const { data } = useLiveQuery((q) => q.from({ c: controls }).orderBy(({ c }) => c.number));
  return data.filter((control) => control.kind === kind);
}

function Desk({ link, power, delayed }: { link: Link; power: number; delayed: boolean }) {
  const rods = useControls("rods");
  const pumps = useControls("pump");
  const [problem, setProblem] = useState("");
  const [delay, setDelay] = useState(delayed);
  const disabled = link === "connecting" || link === "refused";

  /** A refusal is in the journal already, for everybody to see. */
  function run(done: Promise<unknown>) {
    setProblem("");
    done.catch((error: unknown) => {
      if (error instanceof Refused) return;
      console.error(error);
      setProblem("The station did not take the command. Try again.");
    });
  }

  return (
    <>
      <section className="panel mimic-panel">
        <Mimic power={power} pumps={pumps.map((pump) => pump.value === 1)} moving={link === "live"} />
      </section>
      <footer className="desk">
        <section className="panel levers" aria-label="Control rods">
          {rods.map(({ id, number, value, $hasPendingWrites }) => (
            <Lever
              key={id} label={`Rods ${number}`} value={value} pending={$hasPendingWrites} disabled={disabled}
              onMove={(next) => next !== value && run(setRods({ id, number, value: next }).when("settled"))}
            />
          ))}
        </section>
        <section className="panel knobs" aria-label="Main circulation pumps">
          {pumps.map(({ id, number, value, $hasPendingWrites }) => (
            <Knob
              key={id} label={`Pump ${number}`} value={value} pending={$hasPendingWrites} disabled={disabled}
              onMove={(next) => run(setPump({ id, number, value: next }).when("settled"))}
            />
          ))}
        </section>
        <section className="panel scram">
          <button type="button" disabled={disabled} onClick={() => run(scram().when("settled"))}>Scram</button>
          <span>Emergency shutdown</span>
        </section>
        <section className="panel journal">
          <Journal problem={problem} />
          <div className="switches">
            <button type="button" className={link === "lost" ? "on" : ""} disabled={disabled} onClick={() => run(post("demo/cut-link"))}>
              Cut the link
            </button>
            <button
              type="button" className={delay ? "on" : ""} aria-pressed={delay} disabled={disabled}
              onClick={() => run(post<{ on: boolean }>("demo/delay", { on: !delay }).then(({ on }) => setDelay(on)))}
            >
              API delay: {delay ? "2 s" : "off"}
            </button>
          </div>
        </section>
      </footer>
    </>
  );
}

function Journal({ problem }: { problem: string }) {
  const { data } = useLiveQuery((q) => q.from({ e: events }).orderBy(({ e }) => e.id, "desc").limit(7));
  return (
    <ol aria-label="Journal">
      {data.toReversed().map(({ id, at, text }) => <li key={id}><time>{at.toTimeString().slice(0, 8)}</time> {text}</li>)}
      {problem && <li role="alert">{problem}</li>}
    </ol>
  );
}

export function Room({ delayed }: { delayed: boolean }) {
  const { link, station } = useStation();
  return (
    <main className={`room ${link}`}>
      <Annunciator link={link} />
      <Plate link={link} name={station?.name ?? "Unit 1"} />
      <CorePanel />
      <Meters kind="dial" />
      <Meters kind="edge" />
      <Recorders />
      <Desk link={link} power={station?.power ?? 0} delayed={delayed} />
    </main>
  );
}
