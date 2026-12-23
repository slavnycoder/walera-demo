/** What the operator can do: the control moves at once, the server decides. */
import { createOptimisticAction } from "@tanstack/react-db";
import { controls, source, unit } from "./walera.ts";

/** The protection system said no: it is in the journal, for everybody to see. */
export class Refused extends Error {}

/** Django does not let this user do it. */
export class Forbidden extends Error {}

export async function post<T>(path: string, body?: unknown): Promise<T> {
  const csrf = /(?:^|; )csrftoken=([^;]*)/.exec(document.cookie)?.[1] ?? "";
  const response = await fetch(`/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRFToken": csrf },
    body: JSON.stringify(body ?? null),
  });
  if (response.status === 409) throw new Refused((await response.json()).detail[0].msg);
  if (response.status === 403) throw new Forbidden(`${path}: HTTP 403`);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

/** Resolves when the change is on the screen. An optimistic edit holds until then; if this throws, it goes back. */
async function operate(path: string, body?: unknown): Promise<void> {
  const { tx_id } = await post<{ tx_id: string }>(`units/${unit}/${path}`, body);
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

const dropRods = createOptimisticAction<number[]>({
  onMutate: (raised) => void controls.update(raised, (all) => all.forEach((rods) => void (rods.value = 0))),
  mutationFn: () => operate("scram"),
});

export function scram(): Promise<unknown> {
  const raised = controls.toArray.filter(({ kind, value }) => kind === "rods" && value > 0).map(({ id }) => id);
  // An action that moves nothing sends nothing, but a second scram holds the rods for another 15 s.
  return raised.length > 0 ? dropRods(raised).when("settled") : operate("scram");
}

/** Not optimistic: an edit of `stations` would hold back the instruments, which arrive with it. */
export const openCore = (open: boolean) => operate("core", { open });

export const cutLink = () => operate("cut-link");
