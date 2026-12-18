import { configDefaults, defineConfig } from "vitest/config";

// `npm test` runs the fast unit tests. The e2e tests need the web server, the
// worker and Redis running, so they have their own command (npm run test:e2e).
export default defineConfig({
  test: { exclude: [...configDefaults.exclude, "tests/e2e/**"] },
});
