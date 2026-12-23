import { expect } from "@playwright/test";

export const lever = (page, n) => page.getByRole("slider", { name: `Rods ${n}` });
export const knob = (page, n) => page.getByRole("switch", { name: `Pump ${n}` });
export const lamp = (page, name) => page.locator(".window", { hasText: name });
export const journal = (page) => page.getByRole("list", { name: "Journal" });
export const dial = (page, name) => page.getByRole("img", { name: new RegExp(`^${name}: `) });
export const live = (page, timeout = 30_000) =>
  expect(page.locator(".plate")).toContainText(/Live, [45] updates, \d{3} rows/, { timeout });

export async function enter(page, url = "/") {
  await page.goto(url);
  await live(page);
}

/** Takes the handle and pulls it, as a hand does. */
export async function drag(page, slider, to) {
  const box = await slider.boundingBox();
  const grip = box.height * 0.147; // the handle is 2.2 of 15 rem
  const y = (value) => box.y + grip / 2 + (1 - value / 100) * (box.height - grip);
  const x = box.x + box.width / 2;
  await page.mouse.move(x, y(Number(await slider.inputValue())));
  await page.mouse.down();
  await page.mouse.move(x, y(to), { steps: 8 });
}

export async function pull(page, slider, to) {
  await drag(page, slider, to);
  await page.mouse.up();
}
