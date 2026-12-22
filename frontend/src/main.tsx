import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "./room.css";
import { post } from "./operations.ts";
import { Room } from "./Room.tsx";

const root = createRoot(document.getElementById("root")!);

// The session cookie first: Walera asks Django with it.
post<{ delay: boolean }>("session").then(
  ({ delay }) => root.render(<StrictMode><Room delayed={delay} /></StrictMode>),
  (error: unknown) => {
    console.error(error);
    root.render(<p className="down">The station does not answer. Reload the page in a moment.</p>);
  },
);
