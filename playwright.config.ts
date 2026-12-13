import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests', testMatch: '**/*.spec.ts', fullyParallel: false, workers: 1,
  reporter: 'list', timeout: 45_000, expect: {timeout: 6000},
  use: {screenshot: 'only-on-failure'},
})
