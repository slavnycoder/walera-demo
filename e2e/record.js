// Records docs/control-room.gif for the README. Needs the running demo and ffmpeg.
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { knob, lever, pull } from "./hall.js";
import { operatorURL as baseURL, toNominal } from "./station.js";

const size = { width: 1440, height: 808 };
const browser = await chromium.launch();
const context = await browser.newContext({ baseURL, viewport: size, recordVideo: { dir: "test-results/video", size } });
await toNominal(context.request);
const page = await context.newPage();
const opened = Date.now();
await page.goto("/");
await page.locator(".dial").first().waitFor();
await page.waitForTimeout(1500);
const start = (Date.now() - opened) / 1000;

await page.waitForTimeout(1000);
await pull(page, lever(page, 3), 74);
await page.waitForTimeout(1200);
for (const n of [1, 2, 3]) await knob(page, n).click();
await page.getByRole("button", { name: "API delay" }).click();
await page.waitForTimeout(500);
await pull(page, lever(page, 5), 80); // refused after 2 s
await page.waitForTimeout(3500);
await page.getByRole("button", { name: "API delay" }).click();
await page.getByRole("button", { name: "Cut the link" }).click();
await page.waitForTimeout(5000);
const length = (Date.now() - opened) / 1000 - start;
await context.close();
await browser.close();

const filter = "fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none";
const video = await page.video().path();
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(start), "-t", String(length), "-i", video, "-vf", filter, "../docs/control-room.gif"]);
