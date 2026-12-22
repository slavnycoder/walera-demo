/** What the operator can do: the control moves at once, the server decides. */
import { createOptimisticAction } from "@tanstack/react-db";
import { controls, source } from "./walera.ts";

export class Refused extends Error {}

export async function post<T>(path: string, body?: unknown): Promise<T> {
  const csrf = /(?:^|; )csrftoken=([^;]*)/.exec(document.cookie)?.[1] ?? "";
  const response = await fetch(`/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
    body: JSON.stringify(body ?? null),
  });
  if (response.status === 409) throw new Refused((await response.json()).detail[0].msg);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

/** Until this resolves, the control keeps the operator's value; if it throws, it goes back. */
async function operate(path: string, body?: unknown): Promise<void> {
  const { tx_id } = await post<{ tx_id: string }>(path, body);
  await source.synced(tx_id);
}

interface Move {
  id: number;
  number: number;
  value: number;
}

export const setRods = createOptimisticAction<Move>({
  onMutate: ({ id, value }) => void controls.update(id, (rods) => void (rods.value = value)),
  mutationFn: ({ number, value }) => operate(`rods/${number}`, { value }),
});

export const setPump = createOptimisticAction<Move>({
  onMutate: ({ id, value }) => void controls.update(id, (pump) => void (pump.value = value)),
  mutationFn: ({ number, value }) => operate(`pumps/${number}`, { on: value === 1 }),
});

export const scram = createOptimisticAction<void>({
  onMutate: () => {
    for (const control of controls.toArray) {
      if (control.kind === "rods" && control.value > 0) controls.update(control.id, (rods) => void (rods.value = 0));
    }
  },
  mutationFn: () => operate("scram"),
});
