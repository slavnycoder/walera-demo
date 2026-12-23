// Who sees what, judged by the bytes that arrive and not by what a page shows of them.
import { expect, test } from "@playwright/test";
import { enter, journal, knob, lever, live } from "./hall.js";
import { compose, listen, operatorURL, toNominal, visitorURL } from "./station.js";

const noClearance = (page) => page.getByText("No clearance");
const key = (page) => page.getByRole("button", { name: "Core open to visitors" });
const columns = (stream, table) =>
  [...new Set(stream.rows().filter(([name]) => name === table).flatMap(([, row]) => Object.keys(row)))].sort();

test.beforeEach(({ request }) => toNominal(request));

for (const unit of [1, 2]) {
  test(`a visitor of unit ${unit} gets neither the controls nor the closed core`, async ({ page, request }) => {
    const [visitor, operator] = [await listen(request, visitorURL, unit), await listen(request, operatorURL, unit)];
    await enter(page, unit === 1 ? "/" : "/2");
    await lever(page, 3).press("ArrowUp");
    for (const stream of [visitor, operator]) {
      await expect.poll(() => stream.text).toMatch(/event: tx[^]*Rods 3 set to 51 %/); // the change itself came
      stream.close();
    }
    expect(visitor.text).not.toContain('"controls"');
    expect(columns(visitor, "channels")).toEqual(["id", "is_rod", "station_id", "x", "y"]);
    expect(columns(operator, "controls")).toEqual(["id", "kind", "number", "station_id", "value"]);
    expect(columns(operator, "channels")).toContain("value");
  });
}

test("the key opens and closes the core on an open page", async ({ page, context, request }) => {
  const visitor = await context.newPage();
  await enter(visitor, visitorURL);
  await visitor.evaluate(() => (window.sameDocument = true));
  await expect(visitor.getByText("Visitor", { exact: true })).toBeVisible();
  await expect(visitor.getByRole("slider")).toHaveCount(0);
  await expect(noClearance(visitor)).toBeVisible();
  await enter(page);

  const closed = await listen(request, visitorURL, 1);
  await key(page).click();
  await expect(key(page)).toHaveAttribute("aria-pressed", "true");
  await expect(noClearance(visitor)).toBeHidden({ timeout: 10_000 });
  await expect.poll(() => closed.ended, { timeout: 10_000 }).toBe(true);
  expect(closed.text).toContain('{"reason":"grants_changed"}');
  expect(columns(closed, "channels")).not.toContain("value"); // up to its last byte

  const open = await listen(request, visitorURL, 1);
  await expect.poll(() => open.text).toContain("event: tx");
  expect(columns(open, "channels")).toContain("value");
  expect(open.text).not.toContain('"controls"');

  await key(page).click();
  await expect(noClearance(visitor)).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => open.ended, { timeout: 10_000 }).toBe(true);
  const again = await listen(request, visitorURL, 1);
  await expect.poll(() => again.text).toContain("event: tx");
  again.close();
  expect(columns(again, "channels")).not.toContain("value");
  await live(visitor);
  expect(await visitor.evaluate(() => window.sameDocument)).toBe(true);
});

test("each turn of the key arrives in time, however many there were", async ({ page, context }) => {
  const visitor = await context.newPage();
  await enter(visitor, visitorURL);
  await enter(page);
  for (const open of [true, false, true, false, true]) {
    await key(page).click();
    await expect(noClearance(visitor)).toBeVisible({ visible: !open, timeout: 9_000 }); // 6 s and a reserve
  }
  await visitor.route("**/sse/**", (route) => route.abort());
  await key(page).click();
  await expect(visitor.locator(".plate")).toContainText("Link lost", { timeout: 10_000 });
});

test("the plate of a visitor holds its text at any size of the window", async ({ page }) => {
  await enter(page, visitorURL);
  for (const [width, height] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    const [plate, nav, clock] = await Promise.all(["", " nav", " .clock"].map((part) => page.locator(`.plate${part}`).boundingBox()));
    expect(nav.y + nav.height).toBeLessThan(plate.y + plate.height);
    expect(nav.x + nav.width).toBeLessThan(clock.x);
  }
});

test.describe("a deactivated visitor", () => {
  // Past the admin, so that it works whatever broke there.
  test.afterEach(() => compose(
    "exec", "-T", "postgres", "psql", "-U", "app", "-d", "station", "-v", "ON_ERROR_STOP=1",
    "-c", "UPDATE auth_user SET is_active = true WHERE username = 'visitor'",
  ));

  test("loses the screen", async ({ page, context, request }) => {
    const visitor = await context.newPage();
    await enter(visitor, visitorURL);
    await expect(visitor.locator(".dial")).toHaveCount(12);
    const stream = await listen(request, visitorURL, 1);

    await enter(page); // signs the operator in
    await page.goto("/admin/auth/user/");
    await page.getByRole("link", { name: "visitor" }).click();
    await page.getByRole("checkbox", { name: "Active" }).uncheck();
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await expect(visitor.locator(".plate")).toContainText("Not available", { timeout: 10_000 });
    await expect(visitor.locator(".dial")).toHaveCount(0);
    await expect(journal(visitor).getByRole("listitem")).toHaveCount(0);
    await expect.poll(() => stream.ended, { timeout: 10_000 }).toBe(true);
    expect(stream.text).toContain('{"reason":"auth_revoked"}');
  });
});

test("the overview gets four columns of the stations and nothing else", async ({ page, request }) => {
  await page.goto("/grid");
  for (const unit of [1, 2]) {
    const panel = page.locator(".unit", { hasText: `Unit ${unit}` });
    await expect(panel.getByText("Running")).toBeVisible();
    await expect(panel.getByRole("img", { name: new RegExp(`^Unit ${unit}, thermal power: \\d{4} MW`) })).toBeVisible();
  }
  for (const url of [operatorURL, visitorURL]) {
    const stream = await listen(request, url, "all");
    await expect.poll(() => stream.text.split("event: tx").length).toBeGreaterThan(5);
    stream.close();
    expect([...new Set(stream.rows().map(([table]) => table))]).toEqual(["stations"]);
    expect(columns(stream, "stations")).toEqual(["id", "name", "power", "scram_until"]);
    expect(new Set(stream.rows().map(([, row]) => Number(row.id)))).toEqual(new Set([1, 2]));
  }
});

test("both units saved at once: the halls start over, the overview does not", async ({ page, context, request }) => {
  const second = await context.newPage();
  await enter(second, "/2");
  await enter(page);
  const halls = [await listen(request, operatorURL, 1), await listen(request, operatorURL, 2)];
  const all = await listen(request, operatorURL, "all");

  const admin = await context.newPage();
  await admin.goto("/admin/plant/control/");
  for (const unit of [1, 2]) await admin.getByRole("row", { name: `pump 4 Unit ${unit}` }).getByRole("spinbutton").fill("0");
  await admin.getByRole("button", { name: "Save" }).click();

  for (const hall of halls) {
    await expect.poll(() => hall.ended).toBe(true);
    expect(hall.text).toContain('{"reason":"multi_root"}');
  }
  for (const hall of [page, second]) {
    await expect(knob(hall, 4)).toHaveAttribute("aria-checked", "false");
    await live(hall);
  }
  const before = all.text.length;
  await expect.poll(() => all.text.length).toBeGreaterThan(before + 1000);
  expect(all.ended).toBe(false);
  expect(all.text).not.toContain("event: error");
  all.close();
});
