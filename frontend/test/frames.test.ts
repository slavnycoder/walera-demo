import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameReader, readable, size, summarize } from "../src/frames.ts";

const TX = {
  tx_id: 757,
  commit_ts: "2026-10-29T19:10:33.862668Z",
  changes: [
    { op: "update", table: "stations", pk: "1", data: { id: "1", name: "Unit 1 °C ☢ 😀" } },
    { op: "update", table: "sensors", pk: "4", data: { id: "4", value: 284 } },
    { op: "update", table: "sensors", pk: "4", data: { id: "4", value: 285 } },
    { op: "delete", table: "sensors", pk: "5" },
  ],
};
const TX_FRAME = `id: 757\nevent: tx\ndata: ${JSON.stringify(TX)}\n\n`;
const STREAM = `retry: 15000\n\n${TX_FRAME}:\n\nevent: error\ndata: {"reason":"grants_changed"}\n\n`;
const bytes = new TextEncoder().encode(STREAM);

test("a stream reads the same wherever it is cut, also inside a character", () => {
  const whole = createFrameReader()(bytes);
  assert.deepEqual(whole.map(({ event }) => event), ["tx", "error"]);
  assert.deepEqual(JSON.parse(whole[0]!.data), TX);
  assert.equal(whole[0]!.bytes, Buffer.byteLength(TX_FRAME));
  for (let step = 1; step < 12; step++) {
    const read = createFrameReader();
    const frames = [];
    for (let at = 0; at < bytes.length; at += step) frames.push(...read(bytes.subarray(at, at + step)));
    assert.deepEqual(frames, whole, `chunks of ${step}`);
  }
});

test("a frame comes out with its last byte, not before", () => {
  const read = createFrameReader();
  const frame = new TextEncoder().encode(TX_FRAME);
  assert.deepEqual(read(frame.subarray(0, -1)), []);
  assert.equal(read(frame.subarray(-1)).length, 1);
});

test("a line says what the frame holds", () => {
  const say = (event: string, data: string) => summarize({ event, data, bytes: 0 });
  assert.deepEqual(say("tx", JSON.stringify(TX)), { title: "tx 757", rows: { stations: 1, sensors: 2 } });
  assert.deepEqual(say("initial_data", '{"stations":[{"id":1}],"alarms":[]}'), {
    title: "snapshot", rows: { stations: 1, alarms: 0 },
  });
  assert.deepEqual(say("error", '{"reason":"multi_root"}'), { title: "error: multi_root" });
  assert.deepEqual(say("shutdown", '{"reason":"service_restart"}'), { title: "shutdown: service_restart" });
  assert.equal(size(14_249), "14.2 KB");
  assert.equal(size(52), "52 B");
});

test("what is not as expected is printed all the same", () => {
  for (const data of ["", "{", "null", "{}", '{"changes":5}', '{"changes":[null]}']) {
    assert.deepEqual(summarize({ event: "tx", data, bytes: 0 }), { title: "tx, unreadable" });
  }
  assert.equal(readable("{oops"), "{oops");
});

test("the JSON has a line for each row", () => {
  assert.equal(
    readable('{"tx_id":7,"changes":[{"op":"delete","pk":"1"},{"op":"insert","data":{"id":2,"at":null}}],"none":[]}'),
    `{
 "tx_id": 7,
 "changes": [
  { "op": "delete", "pk": "1" },
  { "op": "insert", "data": { "id": 2, "at": null } }
 ],
 "none": []
}`,
  );
});
