import { expect, test } from "@playwright/test";
import { toNominal } from "./station.js";

const lever = (page, n) => page.getByRole("slider", { name: `Rods ${n}` });
const knob = (page, n) => page.getByRole("switch", { name: `Pump ${n}` });
const lamp = (page, name) => page.locator(".window", { hasText: name });
const journal = (page) => page.getByRole("list", { name: "Journal" });
const dial = (page, name) => page.getByRole("img", { name: new RegExp(`^${name}: `) });

async function enter(page) {
  await page.goto("/");
  await expect(page.locator(".plate")).toContainText(/Live, [45] updates, \d{3} rows/, { timeout: 15_000 });
}

/** Takes the handle and pulls it, as a hand does. */
async function pull(page, slider, to) {
  const box = await slider.boundingBox();
  const grip = box.height * 0.147; // the handle is 2.2 of 15 rem
  const y = (value) => box.y + grip / 2 + (1 - value / 100) * (box.height - grip);
  const x = box.x + box.width / 2;
  await page.mouse.move(x, y(Number(await slider.inputValue())));
  await page.mouse.down();
  await page.mouse.move(x, y(to), { steps: 8 });
  await page.mouse.up();
}

test.beforeEach(({ request }) => toNominal(request));

test("the wall is alive", async ({ page }) => {
  const problems = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(error.message));
  await enter(page);
  await expect(page.locator(".dial")).toHaveCount(12);
  await expect(page.locator(".edge")).toHaveCount(36);
  await expect(page.locator(".window")).toHaveCount(24);
  const seen = new Set();
  for (let i = 0; i < 10; i++) {
    seen.add(await dial(page, "Neutron flux").getAttribute("aria-label"));
    await page.waitForTimeout(200);
  }
  expect(seen.size).toBeGreaterThan(3);
  expect(problems).toEqual([]);
});

test("a dragged lever is accepted and shows in the other tab", async ({ page, context }) => {
  const other = await context.newPage();
  await enter(other);
  await enter(page);
  await pull(page, lever(page, 3), 70);
  const value = Number(await lever(page, 3).inputValue());
  expect(Math.abs(value - 70)).toBeLessThan(4);
  await expect(journal(other)).toContainText(`Rods 3 set to ${value} %`);
  await expect(lever(other, 3)).toHaveValue(String(value));
  await expect(page.locator(".lever.pending")).toHaveCount(0);
});

test("a refused lever goes back, and everybody sees why", async ({ page, context }) => {
  const other = await context.newPage();
  await enter(other);
  await enter(page);
  await page.getByRole("button", { name: "API delay" }).click();
  await expect(page.getByRole("button", { name: "API delay: 2 s" })).toBeVisible();
  for (const n of [1, 2, 3]) await knob(page, n).click();
  await expect(knob(page, 1)).toHaveAttribute("aria-checked", "false"); // at once
  await expect(page.locator(".knob.pending")).toHaveCount(3);
  await expect(page.locator(".knob.pending")).toHaveCount(0, { timeout: 10_000 });

  await pull(page, lever(page, 2), 90);
  expect(Number(await lever(page, 2).inputValue())).toBeGreaterThan(80); // it obeys the hand
  await expect(page.locator(".lever.pending")).toHaveCount(1);
  await expect(lever(page, 2)).toHaveValue("50", { timeout: 5_000 });
  await expect(lamp(page, "Rod blocked")).toHaveClass(/ on/);
  await expect(lamp(other, "Rod blocked")).toHaveClass(/ on/);
  await expect(journal(other)).toContainText("Rods 2 refused: fewer than 3 pumps are running");
});

test("a lever held while the refusal comes goes back when let go", async ({ page }) => {
  await enter(page);
  for (const n of [1, 2, 3]) await knob(page, n).click();
  await expect(lamp(page, "Low flow")).toHaveClass(/ on/);
  await page.getByRole("button", { name: "API delay" }).click();
  await expect(page.getByRole("button", { name: "API delay: 2 s" })).toBeVisible();
  await pull(page, lever(page, 2), 90);
  await page.mouse.down(); // takes it again and does not move it
  await expect(lamp(page, "Rod blocked")).toHaveClass(/ on/);
  await expect(page.locator(".lever.pending")).toHaveCount(0);
  await page.mouse.up();
  await expect(lever(page, 2)).toHaveValue("50");
});

test("a knob turns by dragging and by the keyboard", async ({ page }) => {
  await enter(page);
  const box = await knob(page, 5).boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x - 12, y - 15);
  await page.mouse.down();
  await page.mouse.move(x + 25, y - 15, { steps: 6 });
  await page.mouse.up();
  await expect(knob(page, 5)).toHaveAttribute("aria-checked", "true");
  await expect(journal(page)).toContainText("Pump 5 started");
  await knob(page, 5).press("Space");
  await expect(journal(page)).toContainText(/Pump 5 started.*Pump 5 stopped/s); // the newest line is the last
  await lever(page, 1).press("ArrowUp");
  await expect(journal(page)).toContainText("Rods 1 set to 51 %");
});

test("a change in the Django admin moves the wall", async ({ page, context }) => {
  await enter(page);
  const admin = await context.newPage();
  await admin.goto("/admin/plant/control/");
  const row = admin.getByRole("row", { name: /pump 4/ });
  await row.getByRole("spinbutton").fill("0");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(knob(page, 4)).toHaveAttribute("aria-checked", "false");
});

test("after a cut link the wall stands still and catches up", async ({ page }) => {
  await enter(page);
  await page.getByRole("button", { name: "Cut the link" }).click();
  await expect(page.locator(".plate")).toContainText("Link lost, holding last values");
  await expect(lamp(page, "Link lost")).toHaveClass(/ on/);
  await expect(page.locator(".dial")).toHaveCount(12); // the last values stay
  await expect(page.locator(".plate")).toContainText(/Live, [45] updates/, { timeout: 15_000 });
  await expect(lamp(page, "Link lost")).not.toHaveClass(/ on/);
});

// Last: it holds the rods for 15 s.
test("scram drops all rods", async ({ page }) => {
  await enter(page);
  await page.getByRole("button", { name: "Scram" }).click();
  for (let n = 1; n <= 8; n++) await expect(lever(page, n)).toHaveValue("0");
  await expect(lamp(page, "Scram")).toHaveClass(/ on/);
  await expect(journal(page)).toContainText("Scram by the operator");
});
