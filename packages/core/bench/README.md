<!-- Generated from results/ and budget.json. Do not edit; run "pnpm report" -->

# Benchmarks

Each number is the median of new processes, one per round. Client and server run on 127.0.0.1.

Build the packages with `pnpm build` first, then run in this folder:

| Command | What it does |
|---|---|
| `pnpm bench` | Records all results, writes this file and checks the budgets. For an idle machine only |
| `pnpm bench:short` | Runs the short cells and checks their budgets. Writes to `temp/bench`, not to `results` |
| `pnpm bench:<name>` | Records one benchmark |
| `pnpm budget` | Checks the recorded results |
| `pnpm budget --baseline` | Takes the recorded rates as the new baselines |
| `pnpm report` | Writes this file from the recorded results |
| `pnpm report:check` | Fails when this file does not match the results |

`BENCH_ROUNDS` changes the number of rounds (3). `BENCH_RESULTS` names another folder for the results.

No results are recorded yet.

## Budgets

A budget that is exceeded is reported and stops nothing. Counts are the worst of all rounds.

| Budget | Limit | Measured | Status |
|---|---:|---:|---:|
| Empty HTTP scenario | at most 10 ms |  | **not measured** |
| Process exit after an HTTP scenario | at most 100 ms |  | **not measured** |
| Process exit after a WebSocket scenario | at most 100 ms |  | **not measured** |
| Process exit after a TCP scenario | at most 100 ms |  | **not measured** |
| Process exit after a gRPC unary scenario | at most 100 ms |  | **not measured** |
| Process exit after a gRPC stream scenario | at most 100 ms |  | **not measured** |
| 1000 HTTP test cases one after another | at most 400 ms |  | **not measured** |
| 1000 HTTP test cases one after another: failed | at most 0 test cases |  | **not measured** |
| 4000 HTTP test cases in parallel | at most 2,000 ms |  | **not measured** |
| 4000 HTTP test cases in parallel: failed | at most 0 test cases |  | **not measured** |
| Stop of 10 idle HTTP servers | at most 20 ms |  | **not measured** |
| Connections for 200 parallel requests with a limit of 4 | at most 4 connections |  | **not measured** |
| 200 parallel requests with a limit of 4: failed | at most 0 test cases |  | **not measured** |
| 100 restarts on one port, 6 processes at once: failed | at most 0 scenarios |  | **not measured** |
| gRPC stream, time for 100,000 messages against 10,000 | at most 15 times |  | **not measured** |
| TCP with delimiter, time for a message of 40 MB against 10 MB | at most 6 times |  | **not measured** |
| TCP with length field, time for a message of 40 MB against 10 MB | at most 6 times |  | **not measured** |
| WebSocket stream, 1 KB messages | at least 229,694 messages/s |  | **not measured** |
| WebSocket stream, 100 KB messages | at least 4,551 messages/s |  | **not measured** |
| Memory for 100 MB over TCP without a delimiter, with a limit of 1 MB | at most 20 MB |  | **not measured** |
| Start of the second gRPC client of one protocol | at most 5 ms |  | **not measured** |
| Choice among 1000 HTTP hooks with literal paths | at most 10 µs |  | **not measured** |
| Choice among 1000 HTTP hooks with path parameters | at most 10 µs |  | **not measured** |
| Choice among 1000 message hooks | at most 10 µs |  | **not measured** |
| 4000 WebSocket steps in 100 parallel test cases | at most 400 ms |  | **not measured** |
| 4000 pairs of hooked and awaited WebSocket messages in one test case | at most 400 ms |  | **not measured** |
| Declaration of assert(), with the note of its place | at most 5 µs |  | **not measured** |
| Stacks formatted for assertions that pass | at most 0 stacks |  | **not measured** |
| Import of core | at most 50 ms |  | **not measured** |
| 500 HTTP scenarios: memory growth per scenario | at most 5 KB |  | **not measured** |
| 500 WebSocket scenarios: memory growth per scenario | at most 5 KB |  | **not measured** |
| 500 TCP scenarios: memory growth per scenario | at most 5 KB |  | **not measured** |
| 500 gRPC unary scenarios: memory growth per scenario | at most 5 KB |  | **not measured** |
| 500 gRPC stream scenarios: memory growth per scenario | at most 5 KB |  | **not measured** |
| 500 HTTP scenarios: hooks left | at most 0 hooks |  | **not measured** |
| 500 WebSocket scenarios: hooks left | at most 0 hooks |  | **not measured** |
| 500 TCP scenarios: hooks left | at most 0 hooks |  | **not measured** |
| 500 gRPC unary scenarios: hooks left | at most 0 hooks |  | **not measured** |
| 500 gRPC stream scenarios: hooks left | at most 0 hooks |  | **not measured** |
| 500 HTTP scenarios: connections left | at most 0 connections |  | **not measured** |
| 500 WebSocket scenarios: connections left | at most 0 connections |  | **not measured** |
| 500 TCP scenarios: connections left | at most 0 connections |  | **not measured** |
| 500 gRPC unary scenarios: connections left | at most 0 connections |  | **not measured** |
| 500 gRPC stream scenarios: connections left | at most 0 connections |  | **not measured** |
