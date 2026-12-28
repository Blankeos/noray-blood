# 0004: Relay threads

Status: accepted (2026-12-29)

## Decision

Relay ports are served by threads of their own. Commands, the registrar, the metrics page and cleanup stay on the main thread.

- **How many.** One per CPU the process may use, up to 8. With a limit on CPU time (`docker --cpus`) that is less than the machine has, one more, so that a thread the system stops half-way doesn't hold up everything. There is no setting.
- **One queue for all.** Every relay port is in one edge-triggered epoll (kqueue on macOS), and all threads wait on it, so whichever is free takes the next port.
- **One thread per port at a time.** A thread claims a port with one atomic add before it reads it. Others that hear about the port meanwhile only add to the count, and the owner reads again. A flow is one sender to one port, so its packets stay in order.
- **Up to 32 datagrams per system call.** `recvmmsg` empties a port, and what one sender has there in a row leaves with one `sendmmsg`. After 8 batches the other ports get their turn.
- **No lock per packet.** Address lookups, limits and timestamps are single atomic words. The bandwidth limits stay exact to the byte: a slice's bytes and its number share a word, so bytes only add up within the same slice. Only making and ending a relay takes a lock.
- **Each thread counts and logs for itself**, and the metrics page adds it up.

`std.Unsafe` can't cross into a Blood thread ([anomalyco/blood#7798](https://github.com/anomalyco/blood/issues/7798)), so the memory that `recvmmsg` fills is only ever an address to Blood, and what Noray needs from it is copied out. The relays read the clock with their own `clock_gettime`; `std.sys.Clock` would work too, as a thread can use the shareable services of whoever starts it.

## Tried in a prototype and left out

The prototype was a small C program with the same shape, measured in the same container.

- **A queue per thread**: worse median latency than one shared queue.
- **A connected socket per flow**: 0 to 5% less CPU, for two more descriptors per player.
- **Waking a second thread only when there is a backlog**: no gain.
- **256 events per wait** instead of 64: a little less CPU, more loss at the limit.
- **A third thread on one CPU**: more loss at the limit.

## Not tried

io_uring (Docker's default seccomp profile blocks it), busy polling, UDP segmentation offload, and larger socket buffers in the real server. The prototype lost nothing at 480,000 packets/s on one CPU with 1 MB buffers, but packets then waited 40 ms, which a game notices more than a lost one. Most of a packet's cost is the kernel's network stack; going past it would take eBPF or XDP, which a drop-in container can't count on.

## What it costs

- About 1 MiB of idle memory: 1.4 MiB, where one thread used 0.6 to 1.0.
- More CPU time than one thread when there are CPUs to spare.
