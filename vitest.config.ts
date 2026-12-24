import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    watch: false,
    fileParallelism: true,
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules'],
    testTimeout: 30000,
    hookTimeout: 60000,
    globalSetup: ['./tests/global-setup.ts'],
    coverage: {
      include: ['packages/*/src/**/*.ts'],
      reporter: ['text', 'html', 'json-summary'],
      reportOnFailure: true,
    },
  },
  resolve: {
    alias: {
      'testurio/internal': resolve(__dirname, './packages/core/src/internal.ts'),
      'testurio': resolve(__dirname, './packages/core/src'),
      '@testurio/protocol-grpc': resolve(__dirname, './packages/protocol-grpc/src'),
      '@testurio/protocol-ws': resolve(__dirname, './packages/protocol-ws/src'),
      '@testurio/protocol-tcp': resolve(__dirname, './packages/protocol-tcp/src'),
      '@testurio/adapter-clickhouse': resolve(__dirname, './packages/adapter-clickhouse/src'),
      '@testurio/adapter-kafka': resolve(__dirname, './packages/adapter-kafka/src'),
      '@testurio/adapter-mongo': resolve(__dirname, './packages/adapter-mongo/src'),
      '@testurio/adapter-pg': resolve(__dirname, './packages/adapter-pg/src'),
      '@testurio/adapter-rabbitmq': resolve(__dirname, './packages/adapter-rabbitmq/src'),
      '@testurio/adapter-redis': resolve(__dirname, './packages/adapter-redis/src'),
      '@testurio/reporter-allure': resolve(__dirname, './packages/reporter-allure/src'),
      '@testurio/codec-protobuf': resolve(__dirname, './packages/codec-protobuf/src'),
      '@testurio/cli': resolve(__dirname, './packages/cli/src'),
    },
  },
});
