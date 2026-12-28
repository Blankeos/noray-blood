# 0001: Noray in Blood alone

Status: accepted (2026-12-29)

## Why

[noray-go](https://github.com/Blankeos/noray-go) already fixed what hurt about the original Node server: crashes on overload, scans over every relay for every packet, and a large image. This repository asks how much further the same design goes in [Blood](https://github.com/anomalyco/blood): a compiled language without a garbage collector or a runtime to carry along.

## What "pure" means

- Everything the server does is Blood: config and `.env` parsing, the trimsock protocol, ids, JSON logs, the Prometheus page and its HTTP, the relay and the event loop.
- No C, Go or JavaScript of ours or anyone else's is linked in, and there are no package dependencies. What is left is the system: the binary calls libc for sockets and files, and in the Docker image that libc is musl, linked statically.
- Test tools are outside the rule: the load generator is noray-go's Go program, and the black-box suites run on Node.

## Compatibility

- The wire is the contract, as written in [protocol.md](../protocol.md).
- noray-go's black-box conformance suite is copied without a change and has to pass, on macOS and Linux.
- noray-go's unit tests, which it ported from the original's `test/spec`, are ported again one for one. A ported test has the Go test's name, so `grep -h '^test "Test' src/*_tests.blood` lists them.

## What differs from noray-go

- One thread for everything but the relays: see [0002](0002-one-event-loop.md) and [0004](0004-relay-threads.md).
- No `go_*` metrics. The `noray_*` and `process_*` ones are the same.
- A metrics request's head is limited to 16 KiB (Go's default is 1 MiB), and `Host` isn't required.
- No `NORAY_GO_TCP_MODE`: there is only one way connections are served.
- Error texts of the system in the log (`err`) are the plain ones, such as `address already in use`, without Go's `listen udp4 ...: bind:` in front.
