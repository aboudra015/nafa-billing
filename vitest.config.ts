import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/nafa_test',
      PUBLIC_URL: 'http://nafa.test',
      SCHEDULER_ENABLED: 'false',
    },
    fileParallelism: false,
    testTimeout: 30_000,
  },
});
