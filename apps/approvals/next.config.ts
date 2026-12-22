// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // D-003: Biome is the repo's sole linter/formatter — ESLint is not used.
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
