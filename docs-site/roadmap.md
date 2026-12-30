# Roadmap

Plans, without dates. They can change.

## Before 1.0

- **Clear failures:** the output of a failed test names the cause first, and a test that checks nothing is reported.
- **Generated types:** `testurio generate` gives usable code for more OpenAPI documents.
- **Counts:** a test checks that a message does not arrive, or arrives an exact number of times.
- **Faults:** a test expects refused connections, sends broken answers and goes on after an outage of its message broker.
- **Diagrams:** the messages of a test case as a sequence diagram.

## Later

- **AsyncAPI:** the CLI generates schemas for WebSocket services and message queues, as it does from OpenAPI and `.proto` files.
- **HTML report:** the messages of a test run in one file for the browser.
