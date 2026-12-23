import { defineConfig } from "@playwright/test";

export default defineConfig({
  workers: 1, // one station for all tests
  timeout: 60_000, // the station itself may stall for seconds on a busy machine
  use: {
    baseURL: `http://localhost:${process.env.PORT ?? 8081}`,
    viewport: { width: 1800, height: 1010 },
    trace: "retain-on-failure",
  },
});
