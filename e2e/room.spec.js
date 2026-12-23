import { expect, test } from "@playwright/test";
import { dial, drag, enter, journal, knob, lamp, lever, live, pull } from "./hall.js";
import { compose, toNominal } from "./station.js";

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
  await expect.poll(async () => seen.add(await dial(page, "Neutron flux").getAttribute("aria-label")).size, { timeout: 20_000 })
    .toBeGreaterThan(3);
  // Chrome says this when any Docker network of the machine comes or goes.
  expect(problems.filter((text) => !text.includes("ERR_NETWORK_CHANGED"))).toEqual([]);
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

test("a lever obeys the hand without animations too", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await enter(page);
  await pull(page, lever(page, 3), 70);
  await expect(journal(page)).toContainText(/Rods 3 set to (6[7-9]|7[0-3]) %/);
});

test("a key held down is one command", async ({ page }) => {
  await enter(page);
  const commands = [];
  page.on("request", (request) => request.url().includes("/rods/") && commands.push(request.postData()));
  await lever(page, 3).focus();
  for (let i = 0; i < 5; i++) await page.keyboard.down("ArrowUp");
  await page.keyboard.up("ArrowUp");
  await expect(journal(page)).toContainText("Rods 3 set to 55 %");
  await expect(lever(page, 3)).toHaveValue("55");
  expect(commands).toEqual(['{"value":55}']);

  // Shift comes while the hand holds the lever, then before the hand does.
  for (const [to, first] of [[70, false], [30, true]]) {
    if (first) await page.keyboard.down("Shift");
    await drag(page, lever(page, 3), to);
    await page.keyboard.down("Shift");
    const value = await lever(page, 3).inputValue();
    await page.mouse.up();
    await expect(journal(page)).toContainText(`Rods 3 set to ${value} %`);
    await page.keyboard.up("Shift");
    expect(commands.splice(1)).toEqual([`{"value":${value}}`]);
    await expect(page.locator(".lever.pending")).toHaveCount(0);
  }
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

test("a lever held here obeys this hand, whatever the neighbour does", async ({ page, context }) => {
  const other = await context.newPage();
  await enter(other);
  await enter(page);
  await drag(page, lever(page, 2), 70);
  const value = await lever(page, 2).inputValue();
  await pull(other, lever(other, 2), 30);
  await expect(journal(page)).toContainText(/Rods 2 set to [23]\d %/); // the news is here
  await expect(lever(page, 2)).toHaveValue(value);
  await page.mouse.up();
  await expect(journal(other)).toContainText(`Rods 2 set to ${value} %`);
  await expect(lever(other, 2)).toHaveValue(value);

  await page.mouse.down(); // now only held, not moved
  await pull(other, lever(other, 2), 30);
  await expect(journal(page)).toContainText(new RegExp(`set to ${value} %.*Rods 2 set to [23]\\d %`, "s"));
  await expect(lever(page, 2)).toHaveValue(value);
  await page.mouse.up();
  await expect(lever(page, 2)).toHaveValue(await lever(other, 2).inputValue());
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
  const row = admin.getByRole("row", { name: /pump 4 Unit 1/ });
  await row.getByRole("spinbutton").fill("0");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(knob(page, 4)).toHaveAttribute("aria-checked", "false");
});

test("after a cut link the wall stands still and catches up", async ({ page }) => {
  await enter(page);
  const cut = page.getByRole("button", { name: "Cut the link" });
  await cut.click();
  await expect(cut).toHaveClass("pending"); // until the link is back
  await expect(page.locator(".plate")).toContainText("Link lost, holding last values");
  await expect(lamp(page, "Link lost")).toHaveClass(/ on/);
  await expect(page.locator(".dial")).toHaveCount(12); // the last values stay
  await expect(page.locator(".plate")).toContainText(/Live, [45] updates/, { timeout: 15_000 });
  await expect(lamp(page, "Link lost")).not.toHaveClass(/ on/);
  await expect(cut).not.toHaveClass("pending");
});

test("the teletype prints the frames and opens one", async ({ page }) => {
  await enter(page);
  await page.getByRole("button", { name: "Teletype" }).click();
  const tape = page.getByRole("list", { name: "Frames, the newest last" });
  const lines = tape.getByRole("listitem");
  await expect(lines.last()).toContainText(/tx \d+.*rows.*stations/);
  const count = await lines.count();
  await expect.poll(() => lines.count()).toBeGreaterThan(count);

  await lines.last().locator("summary").click();
  await expect(page.getByRole("button", { name: "Run" })).toBeVisible();
  const json = tape.locator("[open] pre");
  await expect(json).toContainText(/"tx_id": \d+[^]*"changes": \[[^]*"table": "sensors"/);
  const last = await lines.last().innerText();
  await page.waitForTimeout(1000);
  expect(await lines.last().innerText()).toBe(last); // it stands still

  await page.getByRole("button", { name: "Run" }).click();
  await expect(json).toHaveCount(0);
  await expect.poll(() => lines.last().innerText()).not.toBe(last);
});

for (const service of ["walera", "backend", "postgres"]) {
  test(`an open page survives a restart of ${service}`, async ({ page }) => {
    test.setTimeout(60_000);
    await enter(page);
    await page.evaluate(() => (window.sameDocument = true));
    compose("restart", service);
    await expect(async () => {
      await lever(page, 4).press("ArrowUp");
      await expect(journal(page)).toContainText(/Rods 4 set to 5[1-9] %/, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 }); // until all of it is up again
    await live(page);
    expect(await page.evaluate(() => window.sameDocument)).toBe(true);
  });
}

// Last: it holds the rods for 15 s.
test("scram drops all rods, of this unit only", async ({ page, context }) => {
  const second = await context.newPage();
  await enter(second, "/2");
  const grid = await context.newPage();
  await grid.goto("/grid");
  await enter(page);
  await page.getByRole("button", { name: "Scram" }).click();
  for (let n = 1; n <= 8; n++) await expect(lever(page, n)).toHaveValue("0");
  await expect(lamp(page, "Scram")).toHaveClass(/ on/);
  await expect(journal(page).getByText("Scram by the operator")).toHaveCount(1);
  await page.getByRole("button", { name: "Scram" }).click(); // moves nothing, but holds the rods longer
  await expect(journal(page).getByText("Scram by the operator")).toHaveCount(2);

  const state = grid.locator(".unit", { hasText: "Unit 1" }).locator(".window");
  await expect(state).toHaveText("Scram");
  await expect(grid.locator(".unit", { hasText: "Unit 2" }).locator(".window")).toHaveText("Running");
  for (let n = 1; n <= 8; n++) await expect(lever(second, n)).toHaveValue("50");
  await expect(lamp(second, "Scram")).not.toHaveClass(/ on/);
  await expect(journal(second)).not.toContainText("Scram by the operator");
  await expect(state).toHaveText("Shut down", { timeout: 25_000 });
  await expect(state).not.toHaveClass(/ on/);
});
