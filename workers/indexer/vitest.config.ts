import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The budget tests run 200 fake circles through the real reader; under a busy pre-push
    // (contracts and web tests in parallel) that can pass 5 s.
    testTimeout: 15_000,
  },
});
