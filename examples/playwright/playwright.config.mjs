import { defineConfig } from '@playwright/test';
import { origin } from './endpoint.mjs';

export default defineConfig({
  webServer: {
    command: 'node server.mjs',
    url: origin,
    reuseExistingServer: true,
  },
  globalSetup: './check.mjs',
  use: { baseURL: origin },
});
