import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: {
      input: ["index.html", "grid.html"],
      checks: { moduleLevelDirective: false }, // the "use client" of TanStack DB means nothing here
    },
  },
});
