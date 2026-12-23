import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "@tanstack/react-db";
import { Knob, Lever } from "./Handles.tsx";
import { Core, Dial, EdgeMeter, Recorder } from "./instruments.tsx";
import { Mimic } from "./Mimic.tsx";
import { cutLink, Forbidden, openCore, post, Refused, scram, setPump, setRods } from "./operations.ts";
import { mountTeletype } from "./teletype.ts";
import { alarms, channels, controls, events, samples, sensors, stations, unit, useStation, type Link } from "./walera.ts";

export interface Session {
  user: string;
  role: "operator" | "visitor";
  delay: boolean;
}

const LINK_TEXT: Record<Exclude<Link, "live">, string> = {
  connecting: "Connecting",
  updating: "Clearance changed, updating",
  lost: "Link lost, holding last values",
  refused: "Not available",
};

interface Changing {
  subscribeChanges(callback: (changes: readonly unknown[]) => void): { unsubscribe(): void };
}
const COLLECTIONS: Changing[] = [stations, sensors, channels, controls, alarms, events, samples];

/** What really arrives: transactions and rows in the last second. */
function useRate() {
  const [rate, setRate] = useState({ updates: 0, rows: 0 });
  useEffect(() => {
    let updates = 0;
    let rows = 0;
    const subscriptions = COLLECTIONS.map((collection) =>
      collection.subscribeChanges((changes) => {
        rows += changes.length;
        if (collection === stations) updates++; // every transaction has the root
      }),
    );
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

/** The same page of the other person: a browser keeps cookies per host name. */
function pageAt(hostname: string): string {
  const url = new URL(location.href);
  url.hostname = hostname;
  return url.href;
}

function Plate({ link, name, visitor }: { link: Link; name: string; visitor: boolean }) {
  const { updates, rows } = useRate();
  const { data } = useLiveQuery((q) => q.from({ s: samples }).orderBy(({ s }) => s.id, "desc").limit(1));
  return (
    <section className="panel plate">
      <div>
        <h1>{name}{visitor && <small>Visitor</small>}</h1>
        {link === "live" ? (
          <p>Live, {updates} updates, {rows} rows per second</p>
        ) : (
          <p role="status">
            {LINK_TEXT[link]} {link === "refused" && <button onClick={() => location.reload()}>Reload</button>}
          </p>
        )}
        <nav>
          <a href={unit === 1 ? "/2" : "/"}>Unit {3 - unit}</a>
          <a href="/grid">Overview</a>
          {visitor ? (
            <a href={pageAt("localhost")}>As the operator</a>
          ) : (
            <a href={pageAt("127.0.0.1")} target="_blank" rel="noopener">Open as a visitor</a>
          )}
        </nav>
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
        return (
          <div
            key={id} className={`window${on ? " on" : ""}${is_critical ? " critical" : ""}`}
            role="img" aria-label={`${name}: ${on ? "on" : "off"}`}
          >
            {name}
          </div>
        );
      })}
    </section>
  );
}

function CorePanel({ visitor }: { visitor: boolean }) {
  const { data } = useLiveQuery(channels);
  const rods = useControls("rods");
  const closed = data.some(({ value }) => value === undefined);
  return (
    <section className="panel core-panel">
      <div className="core-face">
        <Core channels={data} />
        {closed && <p className="sign">No clearance</p>}
      </div>
      <h2>Core, power by channel</h2>
      <div className="rods" role="img" aria-label="Control rods in the core">
        {Array.from({ length: 24 }, (_, i) => (
          <i key={i}>
            {rods.length > 0 && <b style={{ transform: `scaleY(${1 - rods[i % rods.length]!.value / 100})` }} />}
          </i>
        ))}
        {visitor && <p className="sign">Staff only</p>}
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

interface DeskProps {
  link: Link;
  power: number;
  coreOpen: boolean;
  visitor: boolean;
  delayed: boolean;
}

function Desk({ link, power, coreOpen, visitor, delayed }: DeskProps) {
  const rods = useControls("rods");
  const pumps = useControls("pump");
  const [problem, setProblem] = useState("");
  const [delay, setDelay] = useState(delayed);
  const [turning, setTurning] = useState(false);
  const [cutting, setCutting] = useState(false);
  const [teletype, setTeletype] = useState(false);
  const disabled = link === "connecting" || link === "refused";

  function run(done: Promise<unknown>) {
    setProblem("");
    return done.catch((error: unknown) => {
      if (error instanceof Refused) return; // the journal has it
      console.error(error);
      setProblem(
        error instanceof Forbidden
          ? "You may not do this any more. Reload the page."
          : "The station did not take the command. Try again.",
      );
    });
  }

  function turnKey() {
    if (turning) return;
    setTurning(true);
    void run(openCore(!coreOpen)).then(() => setTurning(false));
  }

  function cut() {
    setCutting(true);
    void run(cutLink()).then(() => setCutting(false)); // the link is back
  }

  return (
    <>
      <section className="panel mimic-panel">
        <Mimic power={power} pumps={pumps.map((pump) => pump.value === 1)} moving={link === "live"} />
      </section>
      <footer className="desk">
        {visitor ? (
          <section className="panel cover"><p className="sign">Staff only</p></section>
        ) : (
          <>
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
              <button type="button" disabled={disabled} onClick={() => run(scram())}>Scram</button>
              <span>Emergency shutdown</span>
            </section>
          </>
        )}
        <section className="panel journal">
          <Journal problem={problem} />
          <div className="switches">
            {!visitor && (
              <>
                <button
                  type="button" className={turning ? "key pending" : "key"} aria-pressed={coreOpen} aria-busy={turning}
                  disabled={disabled} onClick={turnKey} title="Reaches the visitors within 6 seconds"
                >
                  <i /> Core open to visitors: {coreOpen ? "on" : "off"}
                </button>
                <button type="button" className={cutting ? "pending" : ""} aria-busy={cutting} disabled={disabled} onClick={cut}>
                  Cut the link
                </button>
                <button
                  type="button" className={delay ? "on" : ""} aria-pressed={delay} disabled={disabled}
                  onClick={() => run(post<{ on: boolean }>("demo/delay", { on: !delay }).then(({ on }) => setDelay(on)))}
                >
                  API delay: {delay ? "2 s" : "off"}
                </button>
              </>
            )}
            <button
              type="button" className={teletype ? "on" : ""} aria-pressed={teletype} onClick={() => setTeletype(!teletype)}
            >
              Teletype
            </button>
          </div>
        </section>
      </footer>
      {teletype && <Teletype />}
    </>
  );
}

function Teletype() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => mountTeletype(ref.current!), []);
  return <aside className="slot" aria-label="Teletype"><div ref={ref} /></aside>;
}

function Journal({ problem }: { problem: string }) {
  const { data } = useLiveQuery((q) => q.from({ e: events }).orderBy(({ e }) => e.id, "desc").limit(6));
  return (
    <ol aria-label="Journal">
      {data.toReversed().map(({ id, at, text }) => <li key={id}><time>{at.toTimeString().slice(0, 8)}</time> {text}</li>)}
      {problem && <li role="alert">{problem}</li>}
    </ol>
  );
}

export function Room({ session }: { session: Session }) {
  const { link, station } = useStation();
  const visitor = session.role === "visitor";
  return (
    <main className="room">
      <Annunciator link={link} />
      <Plate link={link} name={station?.name ?? `Unit ${unit}`} visitor={visitor} />
      <CorePanel visitor={visitor} />
      <Meters kind="dial" />
      <Meters kind="edge" />
      <Recorders />
      <Desk
        link={link} power={station?.power ?? 0} coreOpen={station?.core_open ?? false}
        visitor={visitor} delayed={session.delay}
      />
    </main>
  );
}
