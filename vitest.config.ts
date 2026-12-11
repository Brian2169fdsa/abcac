import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    // e2e/ holds Playwright specs (run with `npm run e2e`), not unit tests.
    exclude: [...configDefaults.exclude, "e2e/**"],
  },
});
