import { defineConfig } from "@playwright/test";

export default defineConfig({
  workers: 1, // one station for all tests
  timeout: 30_000,
  use: {
    baseURL: `http://localhost:${process.env.PORT ?? 8081}`,
    viewport: { width: 1800, height: 1010 },
    trace: "retain-on-failure",
  },
});
