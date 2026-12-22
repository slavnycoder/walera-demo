import assert from "node:assert/strict";
import { test } from "node:test";
import { heat, needleAngle, onDial, share } from "../src/geometry.ts";

test("a needle sweeps from lower left to lower right and stops at the ends", () => {
  assert.equal(needleAngle(0, 0, 100), -135);
  assert.equal(needleAngle(50, 0, 100), 0);
  assert.equal(needleAngle(250, 0, 100), 135);
  assert.equal(needleAngle(0, -400, 400), 0);
});

test("the scale is where the needle points", () => {
  const [x, y] = onDial(0.5, 10);
  assert.ok(Math.abs(x) < 1e-9);
  assert.equal(y, -10);
  assert.ok(onDial(0, 10)[0] < 0 && onDial(1, 10)[0] > 0);
});

test("channels go from green to orange", () => {
  assert.equal(heat(-1), "rgb(52 74 66)");
  assert.equal(heat(1), "rgb(212 98 44)");
  assert.equal(heat(0.5), "rgb(163 165 92)");
  assert.equal(share(3, 0, 4), 0.75);
});
