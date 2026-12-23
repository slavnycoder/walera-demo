/** The screen's data: one Walera connection, one collection per table. */
import { useSyncExternalStore } from "react";
import { createCollection, useLiveQuery } from "@tanstack/react-db";
import type { Status } from "@walera/client";
import { createSource } from "@walera/tanstack-db";
import { tappedFetch } from "./teletype.ts";

export const unit = location.pathname === "/2" ? 2 : 1;

export interface Tables {
  stations: { id: number; name: string; tick: number; power: number; scram_until: Date | null; core_open: boolean };
  sensors: {
    id: number; station_id: number; code: string; name: string; unit: string; kind: "dial" | "edge";
    min: number; max: number; value: number;
  };
  /** `value` does not come to a visitor while the core is closed. */
  channels: { id: number; station_id: number; x: number; y: number; is_rod: boolean; value?: number };
  controls: { id: number; station_id: number; kind: "rods" | "pump"; number: number; value: number };
  alarms: { id: number; station_id: number; position: number; name: string; is_critical: boolean; is_on: boolean };
  events: { id: number; station_id: number; at: Date; text: string };
  samples: { id: number; station_id: number; at: Date; power: number; flow: number; pressure: number };
}

// Changes bring a bigint as text, the snapshot as a number.
const ids = { id: Number, station_id: Number };
const date = (value: string) => new Date(value);

let status: Status = { state: "connecting" };
let announce = () => {};

export const source = createSource<Tables>({
  url: location.origin, // Caddy passes /sse on to Walera; the session cookie goes along
  fetch: tappedFetch, // the teletype prints what passes
  table: "stations",
  pk: unit,
  tables: {
    stations: { parse: { id: Number, tick: Number, scram_until: date } },
    sensors: { parse: ids },
    channels: { parse: ids },
    controls: { parse: ids },
    alarms: { parse: ids },
    events: { parse: { ...ids, at: date } },
    samples: { parse: { ...ids, at: date } },
  },
  onStatus(next) {
    if (next.reason === "refresh") return; // the client's own and at once, not an outage
    status = next;
    announce();
    // Walera ends the stream when the grant changes. After a stream so short the client would
    // wait longer each time; it is no failure, so ask for the new snapshot now.
    if (next.reason === "grants_changed") void source.synced();
  },
});

export const stations = createCollection(source.options("stations"));
export const sensors = createCollection(source.options("sensors"));
export const channels = createCollection(source.options("channels"));
export const controls = createCollection(source.options("controls"));
export const alarms = createCollection(source.options("alarms"));
export const events = createCollection(source.options("events"));
export const samples = createCollection(source.options("samples"));

export type Link = "connecting" | "live" | "updating" | "lost" | "refused";

const LINK = { connecting: "connecting", live: "live", stale: "lost", stopped: "refused" } as const;

function subscribe(listener: () => void) {
  announce = listener;
  return () => void (announce = () => {});
}

export function useStation() {
  const { data } = useLiveQuery(stations);
  const { state, reason } = useSyncExternalStore(subscribe, () => status);
  const link: Link = reason === "grants_changed" ? "updating" : LINK[state];
  return { link, station: data[0] };
}
