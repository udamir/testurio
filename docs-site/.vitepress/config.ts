import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Testurio',
  description: 'Declarative E2E/integration testing framework for distributed systems',
  base: '/testurio/',

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/testurio/favicon.svg' }],
    ['script', { src: 'https://context7.com/widget.js', 'data-library': '/udamir/testurio', 'data-color': '#6366f1' }]
  ],

  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Getting Started', link: '/getting-started/introduction' },
      { text: 'Guide', link: '/guide/components' },
      { text: 'API', link: '/api/core' },
      { text: 'Examples', link: '/examples/http' },
      { text: 'Advanced', link: '/advanced/architecture' },
      { text: 'Roadmap', link: '/roadmap' },
      { text: 'Changelog', link: '/changelog' },
    ],
    sidebar: {
      '/getting-started/': [
        {
          text: 'Getting Started',
          items: [
            { text: 'Introduction', link: '/getting-started/introduction' },
            { text: 'Installation', link: '/getting-started/installation' },
            { text: 'Quick Start', link: '/getting-started/quick-start' },
            { text: 'Core Concepts', link: '/getting-started/core-concepts' },
          ]
        }
      ],
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Components', link: '/guide/components' },
            { text: 'Protocols', link: '/guide/protocols' },
            { text: 'Type Safety', link: '/guide/type-safety' },
            { text: 'Hooks & Mocking', link: '/guide/hooks' },
            { text: 'Matching and Waiting', link: '/guide/matching-and-waiting' },
            { text: 'Errors and Warnings', link: '/guide/errors-and-warnings' },
            { text: 'Native expect()', link: '/guide/expect' },
            { text: 'Polling & Retry', link: '/guide/polling-and-retry' },
            { text: 'Proxy Mode', link: '/guide/proxy-mode' },
            { text: 'Browser', link: '/guide/browser' },
            { text: 'Schema Validation', link: '/guide/schema-validation' },
            { text: 'Test Lifecycle', link: '/guide/test-lifecycle' },
            { text: 'Test Runner', link: '/guide/test-runner' },
            { text: 'Keep Components Running', link: '/guide/kept-components' },
            { text: 'System in a Container', link: '/guide/container' },
            { text: 'CLI', link: '/guide/cli' },
            { text: 'Reporting', link: '/guide/reporting' },
            { text: 'Kafka Broker for Tests', link: '/guides/kafka-test-broker' },
            { text: 'Limits', link: '/guide/limits' },
          ]
        }
      ],
      '/guides/': [
        {
          text: 'Guide',
          items: [
            { text: 'Kafka Broker for Tests', link: '/guides/kafka-test-broker' },
          ]
        }
      ],
      '/migration/': [
        {
          text: 'Migration',
          items: [
            { text: 'To 0.11', link: '/migration/0.11' },
            { text: 'To 0.10', link: '/migration/0.10' },
            { text: 'To 0.9', link: '/migration/0.9' },
            { text: 'gRPC Message Shape', link: '/migration/grpc-message-shape' },
            { text: 'Subscriber per Test Case', link: '/migration/subscriber-per-test-case' },
          ]
        }
      ],
      '/api/': [
        {
          text: 'Core',
          items: [
            { text: 'testurio', link: '/api/core' },
            { text: 'Errors and Warnings', link: '/api/errors' },
          ]
        },
        {
          text: 'Protocols',
          items: [
            { text: 'protocol-grpc', link: '/api/protocol-grpc' },
            { text: 'protocol-ws', link: '/api/protocol-ws' },
            { text: 'protocol-tcp', link: '/api/protocol-tcp' },
          ]
        },
        {
          text: 'Adapters',
          items: [
            { text: 'adapter-redis', link: '/api/adapter-redis' },
            { text: 'adapter-kafka', link: '/api/adapter-kafka' },
            { text: 'adapter-rabbitmq', link: '/api/adapter-rabbitmq' },
            { text: 'adapter-mongo', link: '/api/adapter-mongo' },
            { text: 'adapter-pg', link: '/api/adapter-pg' },
            { text: 'adapter-clickhouse', link: '/api/adapter-clickhouse' },
          ]
        },
        {
          text: 'Browser',
          items: [
            { text: 'browser', link: '/api/browser' },
          ]
        },
        {
          text: 'Test Runner',
          items: [
            { text: 'vitest', link: '/api/vitest' },
          ]
        },
        {
          text: 'Reporting',
          items: [
            { text: 'reporter-allure', link: '/api/reporter-allure' },
          ]
        },
        {
          text: 'CLI',
          items: [
            { text: 'CLI', link: '/api/cli' },
          ]
        }
      ],
      '/examples/': [
        {
          text: 'Examples',
          items: [
            { text: 'HTTP', link: '/examples/http' },
            { text: 'gRPC', link: '/examples/grpc' },
            { text: 'WebSocket', link: '/examples/websocket' },
            { text: 'TCP', link: '/examples/tcp' },
            { text: 'Proxy Mode', link: '/examples/proxy' },
            { text: 'Message Queues', link: '/examples/message-queues' },
            { text: 'DataSources', link: '/examples/datasources' },
            { text: 'Custom Codecs', link: '/examples/custom-codecs' },
            { text: 'REST API of a Service', link: '/examples/rest-api' },
            { text: 'UDP Server', link: '/examples/udp-server' },
          ]
        }
      ],
      '/advanced/': [
        {
          text: 'Advanced',
          items: [
            { text: 'Architecture', link: '/advanced/architecture' },
            { text: 'Build Your Own Component', link: '/advanced/extend' },
            { text: 'Reference of testurio/extend', link: '/advanced/extend-reference' },
            { text: 'Custom Protocol', link: '/advanced/custom-protocol' },
            { text: 'Custom Adapter', link: '/advanced/custom-adapter' },
            { text: 'Custom Reporter', link: '/advanced/custom-reporter' },
            { text: 'Custom Codec', link: '/advanced/custom-codec' },
            { text: 'ProtobufCodec', link: '/advanced/protobuf-codec' },
          ]
        }
      ],
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/udamir/testurio' },
      { icon: 'npm', link: 'https://www.npmjs.com/package/testurio' },
    ],
    search: {
      provider: 'local'
    },
    editLink: {
      pattern: 'https://github.com/udamir/testurio/edit/master/docs-site/:path',
      text: 'Edit this page on GitHub'
    },
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright 2026 Damir Yusipov'
    }
  }
})
