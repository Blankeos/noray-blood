# 0003: Benchmark method

Status: accepted (2026-12-29)

The method and the load generator are [noray-go's](https://github.com/Blankeos/noray-go/blob/main/docs/adr/0003-benchmark-method.md), so that the servers are compared the way it compared itself. No number is taken from its published results: every server was measured again, taking turns on the same machine.

- **Machine.** The published results come from the [Benchmark workflow](../../.github/workflows/bench.yml), on GitHub's `ubuntu-24.04` runners (4 virtual CPUs, 16 GB, nothing else running). `bench/run.sh` does the same on any machine with Docker. One run does everything on one runner, since the next runner may have another processor. The whole benchmark ran twice, both runs are published, and the README's table is the first.
- **Servers.** The last Node version of the original (1.5.1, `4518728`, on `node:22-alpine`), the original as it is today (1.5.7, `1edf616`, which moved to Bun), noray-go (`main`), and this one. Each builds from its own source; the Node image uses `bench/node/Dockerfile`, because the Dockerfile of that version no longer builds.
- **Limits.** Containers with `--cpus=1 --memory=256m --ulimit nofile=65536`, one at a time, a fresh one for every run, on a network of their own.
- **Load.** `bench/loadgen` (Go) in another container without limits speaks the real protocol: `register-host`, the pid to the registrar until `OK`, `connect-relay` per client. A room is 1 host and 5 clients; every client sends to the host's relay port and the host to every client's, 60-200 random bytes, so a room at 30 Hz is 300 packets/s.
- **Latency** is one-way through the server, from a timestamp in the packet and one process's clock. It includes two Docker bridge hops and the load generator's own scheduling, so it is an upper bound. **Loss** counts packets that were sent in the window and never arrived.
- **CPU** is the container's cgroup time over the window (100% is one core), and **memory** the median of 1-second samples of `usage - inactive_file`, which is what `docker stats` shows.
- **Settings.** Relay scenarios raise the bandwidth limits so that they never interfere, and use ports 46000-50999. Idle, startup and "limits" use the defaults.
- **Startup** is from the container's `StartedAt` to the first accepted connection, polled every millisecond, so it includes Docker's own work.
- **Capacity**: 50 rooms, the rate raised step by step with 8-second windows; the result is the highest step with at most 1% loss.
- **Two CPUs**: the same sweep with `--cpus=2`, because this server has one thread and the others can use more.
- **Repeats.** The servers take turns within a run and a different one goes first each time. Tables show medians with the lowest and highest run.
- **Failed starts.** noray 1.5.7 on Bun sometimes exits while starting (`EADDRINUSE`). It is started again and the failure is recorded in `starts.txt`; the other servers have not done this.

## Reading the numbers

- Everything runs on one virtual machine, over a Docker bridge. The numbers compare the servers with each other; they don't predict what a server with its own network card does.
- The host's load is recorded with every result as `host_load`.
- The load generator has the other CPUs. It keeps sending at the rate it is asked to (`pps_offered`) beyond the point where the servers stop keeping up, so what limits the one-CPU runs is the server.
- More than 90% of a relayed packet's cost is the kernel's, for every server here that keeps up. The bridge and its packet filter are a good part of that.
