/** The screen's data: one Walera connection, one collection per table. */
import { createCollection, useLiveQuery } from "@tanstack/react-db";
import { createSource } from "@walera/tanstack-db";

export interface Tables {
  stations: { id: number; name: string; tick: number; power: number; scram_until: Date | null };
  sensors: {
    id: number; station_id: number; code: string; name: string; unit: string; kind: "dial" | "edge";
    min: number; max: number; value: number;
  };
  channels: { id: number; station_id: number; x: number; y: number; is_rod: boolean; value: number };
  controls: { id: number; station_id: number; kind: "rods" | "pump"; number: number; value: number };
  alarms: { id: number; station_id: number; position: number; name: string; is_critical: boolean; is_on: boolean };
  events: { id: number; station_id: number; at: Date; text: string };
  samples: { id: number; station_id: number; at: Date; power: number; flow: number; pressure: number };
}

// Changes bring a bigint as text, the snapshot as a number.
const ids = { id: Number, station_id: Number };
const date = (value: string) => new Date(value);

export const source = createSource<Tables>({
  url: location.origin, // Caddy passes /sse on to Walera; the session cookie goes along
  table: "stations",
  pk: 1,
  tables: {
    stations: { parse: { id: Number, tick: Number, scram_until: date } },
    sensors: { parse: ids },
    channels: { parse: ids },
    controls: { parse: ids },
    alarms: { parse: ids },
    events: { parse: { ...ids, at: date } },
    samples: { parse: { ...ids, at: date } },
  },
});

export const stations = createCollection(source.options("stations"));
export const sensors = createCollection(source.options("sensors"));
export const channels = createCollection(source.options("channels"));
export const controls = createCollection(source.options("controls"));
export const alarms = createCollection(source.options("alarms"));
export const events = createCollection(source.options("events"));
export const samples = createCollection(source.options("samples"));

export type Link = "connecting" | "live" | "lost" | "refused";

export function useStation() {
  const { data, isLoading, isLoadingError, isSyncError, health } = useLiveQuery(stations);
  const link: Link = isLoading ? "connecting" : isLoadingError || health?.error ? "refused" : isSyncError ? "lost" : "live";
  return { link, station: data[0] };
}
