import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

const port = process.env.PORT ?? 8081;
// The host name says who comes: for a browser these are two sites.
export const operatorURL = `http://localhost:${port}`;
export const visitorURL = `http://127.0.0.1:${port}`;

/** Puts both units into their nominal state through the API. */
export async function toNominal(request) {
  const post = async (path, data, headers = {}) => expect((await request.post(`/api/${path}`, { data, headers })).ok()).toBeTruthy();
  await post("session", null);
  const { cookies } = await request.storageState();
  const headers = { "X-CSRFToken": cookies.find(({ name }) => name === "csrftoken").value };
  await post("demo/delay", { on: false }, headers);
  await Promise.all([1, 2].map(async (unit) => {
    await post(`units/${unit}/core`, { open: false }, headers);
    for (let n = 1; n <= 6; n++) await post(`units/${unit}/pumps/${n}`, { on: n !== 5 }, headers);
    await expect(async () => {
      for (let n = 1; n <= 8; n++) await post(`units/${unit}/rods/${n}`, { value: 50 }, headers);
    }).toPass({ timeout: 20_000 }); // a scram holds the rods for 15 s
  }));
}

export const compose = (...args) =>
  execFileSync("docker", ["compose", ...args], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "pipe" });

/** Opens `stations:<pk>` with the cookies of this person and keeps every byte that comes, whatever a page makes of it. */
export async function listen(request, baseURL, pk) {
  await request.post(`${baseURL}/api/session`);
  const { cookies } = await request.storageState();
  const { value } = cookies.find(({ name, domain }) => name === "sessionid" && domain === new URL(baseURL).hostname);
  const hangUp = new AbortController();
  const response = await fetch(`${baseURL}/sse/v1/stations/${pk}`, {
    headers: { Cookie: `sessionid=${value}` },
    signal: hangUp.signal,
  });
  expect(response.status).toBe(200);
  const stream = {
    text: "",
    ended: false,
    close: () => hangUp.abort(),
    /** Every row that came whole, from the snapshot and from the changes: [table, columns]. */
    rows: () => stream.text.split("\n\n").slice(0, -1).flatMap((frame) => {
      const data = JSON.parse(/^data: (.*)$/m.exec(frame)?.[1] ?? "{}");
      if (/^event: tx$/m.test(frame)) return data.changes.filter((change) => change.data).map((change) => [change.table, change.data]);
      if (!/^event: initial_data$/m.test(frame)) return [];
      return Object.entries(data).flatMap(([table, rows]) => rows.map((row) => [table, row]));
    }),
  };
  const decoder = new TextDecoder();
  (async () => {
    for await (const chunk of response.body) stream.text += decoder.decode(chunk, { stream: true });
  })().catch(() => {}).finally(() => (stream.ended = true)); // ended by the test or by a restart
  return stream;
}
