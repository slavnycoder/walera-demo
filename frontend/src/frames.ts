/** Reads the event stream of Walera and says in one line what a frame holds. No DOM, no clock. */

export interface Frame {
  event: string;
  data: string;
  /** Its size on the wire. */
  bytes: number;
}

/** Give it the chunks as they come, wherever they are cut; it returns the frames they complete. */
export function createFrameReader(): (chunk: Uint8Array) => Frame[] {
  const decoder = new TextDecoder(); // keeps half a character until the rest comes
  const encoder = new TextEncoder();
  let line = "";
  let frame: Frame = { event: "", data: "", bytes: 0 };
  return (chunk) => {
    const complete: Frame[] = [];
    const lines = decoder.decode(chunk, { stream: true }).split("\n");
    lines[0] = line + lines[0];
    line = lines.pop()!;
    for (const text of lines) {
      frame.bytes += encoder.encode(text).length + 1;
      if (text.startsWith("event: ")) frame.event = text.slice(7);
      else if (text.startsWith("data: ")) frame.data = text.slice(6);
      else if (text === "") {
        if (frame.event) complete.push(frame); // not a heartbeat, not "retry"
        frame = { event: "", data: "", bytes: 0 };
      }
    }
    return complete;
  };
}

export interface Summary {
  title: string;
  /** Rows per table, for a snapshot and a transaction. */
  rows?: Record<string, number>;
}

/** Never throws: the paper prints also what it does not understand. */
export function summarize({ event, data }: Frame): Summary {
  try {
    const body = JSON.parse(data);
    if (event === "tx") {
      const rows: Record<string, number> = {};
      const seen = new Set<string>();
      for (const { table, pk } of body.changes) {
        if (seen.has(`${table} ${pk}`)) continue; // one row, changed twice
        seen.add(`${table} ${pk}`);
        rows[table] = (rows[table] ?? 0) + 1;
      }
      return { title: `tx ${body.tx_id}`, rows };
    }
    if (event === "initial_data") {
      const rows = Object.entries<unknown[]>(body).map(([table, all]) => [table, all.length]);
      return { title: "snapshot", rows: Object.fromEntries(rows) };
    }
    return { title: body.reason ? `${event}: ${body.reason}` : event };
  } catch {
    return { title: `${event}, unreadable` };
  }
}

/** The frame's JSON with a line for each row of a table: the line breaks deeper than that go. */
export function readable(data: string): string {
  try {
    return JSON.stringify(JSON.parse(data), null, 1).replace(/\n(?: {3,}| {2}(?=[}\]]))/g, " ");
  } catch {
    return data;
  }
}

export const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} KB`);
