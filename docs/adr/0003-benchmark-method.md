# 0003: Benchmark method

Status: accepted (2026-12-29)

The method and the load generator are [noray-go's](https://github.com/Blankeos/noray-go/blob/main/docs/adr/0003-benchmark-method.md), so that the servers are compared the way it compared itself. No number is taken from its published results: every server was measured again, taking turns on the same machine.

- **Machines.** The main results ([`bench/results/mac`](../../bench/results/mac/summary.md)) are from a 12-core Apple M6 Mac mini, in OrbStack's Linux VM. It had other work at the time: a 1-minute load of 11 to 48, median 21, recorded with every result as `host_load`. A second set ([`bench/results/github`](../../bench/results/github/summary.md)) is from GitHub's idle `ubuntu-24.04` runners with 4 virtual CPUs, where each scenario got a runner of its own and so sometimes another processor. The two sets are never mixed in a table.
- **Servers.** The last Node version of the original (1.5.1, `4518728`, on `node:22-alpine`), the original as it is today (1.5.7, `1edf616`, which moved to Bun), noray-go (`main`), and this one. Each builds from its own source; the Node image uses `bench/node/Dockerfile`, because the Dockerfile of that version no longer builds.
- **Limits.** Containers with `--cpus=1 --memory=256m --ulimit nofile=65536`, one at a time, a fresh one for every run, on a network of their own.
- **Load.** `bench/loadgen` (Go) in another container without limits speaks the real protocol: `register-host`, the pid to the registrar until `OK`, `connect-relay` per client. A room is 1 host and 5 clients; every client sends to the host's relay port and the host to every client's, 60-200 random bytes, so a room at 30 Hz is 300 packets/s.
- **Latency** is one-way through the server, from a timestamp in the packet and one process's clock. It includes two Docker bridge hops and the load generator's own scheduling, so it is an upper bound. **Loss** counts packets that were sent in the window and never arrived.
- **CPU** is the container's cgroup time over the window (100% is one core), and **memory** the median of 1-second samples of `usage - inactive_file`, which is what `docker stats` shows.
- **Settings.** Relay scenarios raise the bandwidth limits so that they never interfere, and use ports 46000-50999. Idle, startup and "limits" use the defaults.
- **Startup** is from the container's `StartedAt` to the first accepted connection, polled every millisecond, so it includes Docker's own work.
- **Capacity**: 50 rooms, the rate raised step by step; the result is the highest step where the median run loses at most 1%. On the Mac, one coarse sweep found the region and then every step around it ran 4 times (Node: 3) for 4 seconds; on GitHub it is 5 sweeps with 8-second windows.
- **Two CPUs** (GitHub only): the same sweep with `--cpus=2`, because this server has one thread and the others can use more.
- **Repeats.** 3 on the Mac (startup and idle 5), with 3 to 6-second windows (10 for the bandwidth limits); 5 on GitHub, with windows up to 15 seconds. The servers take turns within a run and a different one goes first each time. Tables show medians with the lowest and highest run.
- **Failed starts.** noray 1.5.7 on Bun sometimes exits while starting (`EADDRINUSE`; 14 of 79 starts on GitHub). It is started again and the failure is recorded in `starts.txt`; the other servers never did this. Bun was not measured on the Mac.

## Reading the numbers

- Everything runs on one virtual machine, over a Docker bridge. The numbers compare the servers with each other; they don't predict what a server with its own network card does.
- On the Mac, a difference that is smaller than the spread of the runs is called a tie, whatever the medians say. Host load moves latency most, CPU per packet and memory least.
- The load generator has the other CPUs. It keeps sending at the rate it is asked to (`pps_offered`) beyond the point where the servers stop keeping up, so what limits the one-CPU runs is the server.
- More than 90% of a relayed packet's cost is the kernel's, for every server here that keeps up. The bridge and its packet filter are a good part of that.
