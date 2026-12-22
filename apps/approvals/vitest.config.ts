// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next compiles JSX itself; vitest needs the automatic runtime for .tsx tests.
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
