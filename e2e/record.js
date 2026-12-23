// Makes the pictures of the README. Needs the running demo and ffmpeg.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { enter, knob, lamp, lever, pull } from "./hall.js";
import { operatorURL, toNominal, visitorURL } from "./station.js";

const size = { width: 1440, height: 808 };
const docs = fileURLToPath(new URL("../docs/", import.meta.url));
const films = mkdtempSync(join(tmpdir(), "films-"));
const film = (name) => join(films, `${name}.webm`);
const PALETTE = "split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=none:diff_mode=rectangle";

function gif(name, filter, ...inputs) {
  const files = inputs.flatMap((input) => ["-i", film(input)]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...files, "-filter_complex", `${filter},${PALETTE}`, `${docs}${name}.gif`]);
}

/** A film has no mouse pointer of its own. */
function drawPointer() {
  addEventListener("DOMContentLoaded", () => {
    const hand = document.createElement("div");
    hand.style = "position: fixed; z-index: 9; top: -20px; left: -20px; width: 22px; height: 22px; translate: -50% -50%;"
      + "border: 3px solid #fff; border-radius: 50%; background: rgb(20 32 26 / 0.35); pointer-events: none";
    document.body.append(hand);
    addEventListener("pointermove", ({ clientX, clientY }) => Object.assign(hand.style, { left: `${clientX}px`, top: `${clientY}px` }), true);
  });
}

async function click(page, target) {
  const box = await target.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.82, { steps: 12 }); // below the text
  await page.mouse.down();
  await page.mouse.up();
}

const browser = await chromium.launch();
const context = await browser.newContext({ baseURL: operatorURL, viewport: size });
await context.addInitScript(drawPointer);
await toNominal(context.request);

const page = await context.newPage();
await enter(page);
const button = (name) => page.getByRole("button", { name });

// The key: the operator beside the visitor.
const visitor = await context.newPage();
await enter(visitor, visitorURL);
const sign = visitor.getByText("No clearance");
await Promise.all([
  page.screencast.start({ path: film("operator"), size }),
  visitor.screencast.start({ path: film("visitor"), size }),
]);
await page.waitForTimeout(1500);
await click(page, button("Core open to visitors"));
await expect(sign).toBeHidden({ timeout: 10_000 });
await page.waitForTimeout(2500);
await click(page, button("Core open to visitors"));
await expect(sign).toBeVisible({ timeout: 10_000 });
await page.waitForTimeout(1500);
await Promise.all([page.screencast.stop(), visitor.screencast.stop()]);
await visitor.close();
// Of each page the plate, the core and the journal: they are equally wide.
const column = (input) => `[${input}]fps=10,split=3[p${input}][c${input}][j${input}];`
  + `[p${input}]crop=358:80:1076:5[P${input}];[c${input}]crop=358:356:5:90[C${input}];[j${input}]crop=358:184:1076:619[J${input}];`
  + `[P${input}][C${input}][J${input}]vstack=3[v${input}];`;
gif("visitor", `${column(0)}${column(1)}[v0]pad=iw+14:ih:0:0:0x22282a[left];[left][v1]hstack=shortest=1`, "operator", "visitor");

// The hall: a lever obeys, a lever is refused, the link is cut.
await page.screencast.start({ path: film("hall"), size });
await page.waitForTimeout(800);
await pull(page, lever(page, 3), 74);
await page.waitForTimeout(700);
for (const n of [1, 2, 3]) await click(page, knob(page, n));
await click(page, button("API delay"));
await expect(button("API delay: 2 s")).toBeVisible();
await pull(page, lever(page, 5), 85); // refused after 2 s
await expect(lamp(page, "Rod blocked")).toHaveClass(/ on/);
await page.waitForTimeout(1200);
await click(page, button("API delay"));
await expect(button("API delay: off")).toBeVisible();
await click(page, button("Cut the link"));
await expect(lamp(page, "Link lost")).toHaveClass(/ on/);
await expect(lamp(page, "Link lost")).not.toHaveClass(/ on/, { timeout: 15_000 });
await page.waitForTimeout(1500);
await page.screencast.stop();
gif("control-room", "[0]fps=8,scale=1000:-1:flags=lanczos", "hall");

await toNominal(context.request);
await page.goto("/grid");
await page.waitForTimeout(5000); // the paper of the teletype fills up
await page.screenshot({ path: `${docs}overview.png` });

await browser.close();
rmSync(films, { recursive: true });
