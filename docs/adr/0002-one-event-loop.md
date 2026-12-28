# 0002: One event loop for everything

Status: replaced for the relays by [0004](0004-relay-threads.md) (2026-12-29). The rest still runs like this.

## Decision

One thread waits on one readiness queue (epoll on Linux, kqueue on macOS) that holds the command listener and its clients, the registrar, every relay port and the metrics page. A turn of the loop handles each ready socket once, closes the connections that ended, runs the timers that are due, and writes the log with one system call.

Nothing locks, because nothing runs at the same time. The relay table is plain data: a packet costs one keyed-hash lookup for its sender and an array index for its target, and no allocation (`TestRelayHotPathAllocations`).

- **Queue tokens carry the row number** of the socket, so there is no table from descriptor to socket. Connections are closed at the end of a turn, so a row can't be reused while the turn still has events for it.
- **One datagram per event.** The queue is level-triggered: a socket with more waiting is reported again, next to the others, so a busy port can't starve a quiet one. It also saves the extra `recvfrom` that finds a socket empty. A relayed packet costs two system calls.
- **An idle client holds no buffer.** Everything is received into one 64 KiB buffer. Only a partial command or unsent output is stored per connection, and it is freed when it is done.
- **Lookups use a keyed hash** (SipHash with a random key), because anyone can choose the address they send from.

## What was measured and left out

A profile of the relay under 200,000 packets/s shows more than 90% of the time in the kernel's network stack, and about 2.5% in Noray's own code. That leaves system calls as the only thing to save.

- **`sendmmsg`**: sending 1, 2, 3, 5 or 16 datagrams per call cost the same per datagram as `sendto` (1.6 to 2.1 µs in a container, without a trend). The cost is the network stack, not the call. It would also need raw pointers, in the part of the server that strangers send bytes to.
- **Several datagrams per event** for a port that is falling behind: 3% more packets at the limit (83,400 to 85,600 a second on a GitHub runner), nothing below it, and more time in the queue. Not worth a second path through the relay.
- **io_uring**: Docker's default seccomp profile blocks it.

## What it costs

- **One core is the ceiling.** noray-go runs relay ports in parallel, so with several free cores it goes further. Given two CPUs on a GitHub runner, it relayed 160,000 packets/s without loss, where this server lost 20% of 100,000. With one core, or a limit of one as in the benchmark, both reach the same rate and this one uses less of the core.
- **One stall stops everyone.** When the machine is so busy that this one thread waits for a core, packets queue up in the sockets and are lost sooner than with two threads that the system can run in turn. Don't run a relay on a machine that is out of CPU.
- **A log reader that stops reading** blocks the loop once the pipe is full, like in any server that writes its log to standard output.
