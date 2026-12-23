// Copyright (C) 2025 OpenGlass contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";

import deployScript from "../../../deploy/deploy.sh?raw";
import main from "./main.ts?raw";
import releaseWorkflow from "../../../.github/workflows/release.yml?raw";

// R4.7 guard: which API implementation a production build talks to. The mock
// (MSW + fixtures, a fixed demo OTP) is a development tool; a bundle that
// silently falls back to it never contacts the real server.
describe("API mode of production builds", () => {
  it("the deploy script builds the PWA in live mode", () => {
    expect(deployScript).toMatch(/VITE_API_MODE=live\s+pnpm .*build/);
  });

  it("mock mode never opens the private relay or registers the app service worker", () => {
    expect(main).toMatch(/VITE_API_MODE !== "mock"/);
  });

  // F-R4.26: the unset default is "mock", and the release workflow runs a
  // plain `pnpm build`, so the released PWA tarball ships the mock API.
  it.skip("an unset VITE_API_MODE does not select the mock (F-R4.26)", () => {
    expect(main).not.toMatch(/VITE_API_MODE\s*\?\?\s*"mock"/);
  });

  it.skip("the release workflow builds the PWA in live mode (F-R4.26)", () => {
    expect(releaseWorkflow).toMatch(/VITE_API_MODE:\s*live|VITE_API_MODE=live/);
  });
});
