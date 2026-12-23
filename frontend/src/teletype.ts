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
      received += chunk.length;
      const at = new Date();
      const frames = read(chunk);
      if (frames.length === 0) return;
      kept.push(...frames.map((frame) => ({ ...frame, at })));
      kept.splice(0, kept.length - KEEP);
      for (const print of papers) print();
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
  const speed = element("span", "speed", "– KB/s");
  const toggle = element("button", "", "Stop");
  const paper = element("ol", "tape");
  toggle.type = "button";
  paper.ariaLabel = "Frames, the newest last";
  head.append(element("h2", "", "Teletype"), speed, toggle);
  root.append(head, paper);
  host.append(root);

  let stopped = false;
  let last: Printed | undefined;
  let painting = 0;
  let striped = false;

  function line(frame: Printed): HTMLLIElement {
    const { title, rows } = summarize(frame);
    const item = element("li", frame.event);
    striped = !striped; // not :nth-child, the stripes would jump when the oldest line goes
    item.classList.toggle("striped", striped);
    const details = element("details", "");
    details.name = "frame"; // the browser keeps one of them open
    const summary = element("summary", "");
    const time = `${frame.at.toTimeString().slice(0, 8)}.${Math.floor(frame.at.getMilliseconds() / 100)}`;
    summary.append(element("time", "", time), element("b", "", title));
    if (rows) {
      const count = Object.values(rows).reduce((sum, n) => sum + n, 0);
      const tables = Object.entries(rows).map(([table, n]) => `${table}\u00a0${n}`);
      summary.append(
        element("span", "count", `${count} ${count === 1 ? "row" : "rows"}`),
        element("span", "tables", tables.join(", ")),
      );
    }
    summary.append(element("span", "size", size(frame.bytes)));
    const json = element("pre", "");
    json.tabIndex = 0;
    details.ontoggle = () => {
      if (!details.open) return;
      stop();
      json.textContent = readable(frame.data);
      item.scrollIntoView({ block: "nearest" });
    };
    details.append(summary, json);
    item.append(details);
    return item;
  }

  function paint() {
    painting = 0;
    if (stopped) return;
    const fresh = kept.slice(kept.indexOf(last!) + 1); // all of them if the last one is long gone
    if (fresh.length === 0) return;
    paper.append(...fresh.map(line));
    while (paper.childElementCount > KEEP) paper.firstElementChild!.remove();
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
    paper.querySelector("details[open]")?.removeAttribute("open");
    print();
  };
  paper.addEventListener("focusin", stop); // a line with the focus must not run away

  let before = { bytes: received, at: performance.now() };
  const timer = setInterval(() => {
    const now = { bytes: received, at: performance.now() };
    speed.textContent = `${((now.bytes - before.bytes) / (now.at - before.at)).toFixed(1)} KB/s`; // bytes per ms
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
