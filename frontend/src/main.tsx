import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "./room.css";
import "./teletype.css";
import { Forbidden, post } from "./operations.ts";
import { Room, type Session } from "./Room.tsx";
import { unit } from "./walera.ts";

document.title = `Unit ${unit}, control room`;
const root = createRoot(document.getElementById("root")!);

// The session cookie first: Walera asks Django with it.
post<Session>("session").then(
  (session) => root.render(<StrictMode><Room session={session} /></StrictMode>),
  (error: unknown) => {
    console.error(error);
    root.render(
      <p className="down">
        {error instanceof Forbidden ? "Not available" : "The station does not answer"}
        <button type="button" onClick={() => location.reload()}>Reload</button>
      </p>,
    );
  },
);
