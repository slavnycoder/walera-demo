/** Prints what the wire brings to this window. It opens no connection of its own: it reads along. */
import { createFrameReader, readable, size, summarize, type Frame } from "./frames.ts";

const KEEP = 40;

interface Printed extends Frame {
  at: Date;
}

const kept: Printed[] = []; // also while no paper is out: a stream's last words matter afterwards
let received = 0;
const papers = new Set<() => void>();

/** For the client's `fetch` option. The client gets every chunk first, then it is read here. */
export const tappedFetch: typeof fetch = async (...request) => {
  const response = await fetch(...request);
  if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) return response;
  const read = createFrameReader();
  // Not tee(): that would keep the connection open after the client has let go of it.
  const tap = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      try {
        received += chunk.length;
        const at = new Date();
        const frames = read(chunk);
        if (frames.length === 0) return;
        kept.push(...frames.map((frame) => ({ ...frame, at })));
        kept.splice(0, kept.length - KEEP);
        for (const print of papers) print();
      } catch (error) {
        console.error("teletype", error); // an error here would end the client's stream
      }
    },
  });
  return new Response(response.body.pipeThrough(tap), response);
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/** Puts the paper into `host`; returns the function that takes it away. */
export function mountTeletype(host: HTMLElement): () => void {
  const root = element("section", "teletype");
  const head = element("header", "");
  const speed = element("output", "speed", "– KB/s");
  const toggle = element("button", "", "Stop");
  const paper = element("ol", "tape");
  toggle.type = "button";
  paper.ariaLabel = "Frames, the newest last";
  head.append(element("h2", "", "Teletype"), speed, toggle);
  root.append(head, paper);
  host.append(root);

  let stopped = false;
  let last: Printed | undefined;
  let opened: { button: HTMLButtonElement; json: HTMLElement } | undefined;
  let painting = 0;
  let striped = false;
  let entry: HTMLButtonElement | undefined;

  /** Tab leads to one line, the arrows from there to the others. */
  function enter(button: HTMLButtonElement) {
    if (entry) entry.tabIndex = -1;
    entry = button;
    entry.tabIndex = 0;
  }

  function closeJson() {
    opened?.json.remove();
    opened?.button.setAttribute("aria-expanded", "false");
    opened = undefined;
  }

  function line(frame: Printed): HTMLLIElement {
    const { title, rows } = summarize(frame);
    const item = element("li", frame.event);
    striped = !striped; // not :nth-child, the stripes would jump when the oldest line goes
    item.classList.toggle("striped", striped);
    const button = element("button", "");
    button.type = "button";
    button.tabIndex = -1;
    button.setAttribute("aria-expanded", "false");
    const time = `${frame.at.toTimeString().slice(0, 8)}.${Math.floor(frame.at.getMilliseconds() / 100)}`;
    button.append(element("time", "", time), element("b", "", title));
    if (rows) {
      const count = Object.values(rows).reduce((sum, n) => sum + n, 0);
      const tables = Object.entries(rows).map(([table, n]) => `${table}\u00a0${n}`);
      button.append(
        element("span", "count", `${count} ${count === 1 ? "row" : "rows"}`),
        element("span", "tables", tables.join(", ")),
      );
    }
    button.append(element("span", "size", size(frame.bytes)));
    button.onclick = () => {
      stop();
      const again = opened?.button === button;
      closeJson();
      if (again) return;
      const json = element("pre", "", readable(frame.data));
      json.tabIndex = 0;
      button.setAttribute("aria-expanded", "true");
      item.append(json);
      item.scrollIntoView({ block: "nearest" });
      opened = { button, json };
    };
    item.append(button);
    return item;
  }

  function paint() {
    painting = 0;
    if (stopped) return;
    const fresh = kept.slice(kept.indexOf(last!) + 1); // all of them if the last one is long gone
    if (fresh.length === 0) return;
    paper.append(...fresh.map(line));
    while (paper.childElementCount > KEEP) paper.firstElementChild!.remove();
    enter(paper.lastElementChild!.querySelector("button")!);
    paper.scrollTop = paper.scrollHeight;
    last = fresh.at(-1);
  }
  const print = () => void (painting ||= requestAnimationFrame(paint));

  function stop() {
    stopped = true;
    toggle.textContent = "Run";
  }
  toggle.onclick = () => {
    if (!stopped) return stop();
    stopped = false;
    toggle.textContent = "Stop";
    closeJson();
    print();
  };
  paper.addEventListener("focusin", ({ target }) => {
    stop(); // a line with the focus must not run away
    if (target instanceof HTMLButtonElement) enter(target);
  });
  paper.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const item = event.target.parentElement!;
    const next = { ArrowUp: item.previousElementSibling, ArrowDown: item.nextElementSibling }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    next?.querySelector("button")!.focus();
  });

  let before = { bytes: received, at: performance.now() };
  const timer = setInterval(() => {
    const now = { bytes: received, at: performance.now() };
    speed.value = `${((now.bytes - before.bytes) / (now.at - before.at)).toFixed(1)} KB/s`; // bytes per ms
    before = now;
  }, 1000);

  papers.add(print);
  paint();
  return () => {
    papers.delete(print);
    clearInterval(timer);
    cancelAnimationFrame(painting);
    root.remove();
  };
}
