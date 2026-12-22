import { expect } from "@playwright/test";

/** Puts the station into its nominal state through the API. */
export async function toNominal(request) {
  const post = async (path, data, headers = {}) => expect((await request.post(`/api/${path}`, { data, headers })).ok()).toBeTruthy();
  await post("session", null);
  const { cookies } = await request.storageState();
  const headers = { "X-CSRFToken": cookies.find(({ name }) => name === "csrftoken").value };
  await post("demo/delay", { on: false }, headers);
  for (let n = 1; n <= 6; n++) await post(`pumps/${n}`, { on: n !== 5 }, headers);
  await expect(async () => {
    for (let n = 1; n <= 8; n++) await post(`rods/${n}`, { value: 50 }, headers);
  }).toPass({ timeout: 20_000 }); // a scram holds the rods for 15 s
}
