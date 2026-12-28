# noray-blood

> [!NOTE]
> **This is a Blood port of [Noray](https://github.com/foxssake/noray) by [Tamás Gálffy / foxssake](https://github.com/foxssake).**
> The protocol, behaviour, word list and tests come from the original (MIT), by way of its Go port, [noray-go](https://github.com/Blankeos/noray-go). noray-blood is a drop-in replacement for both: same TCP commands, same UDP registrar and relays, same `NORAY_*` config, same Prometheus metrics, same JSON logs.

A simple connection orchestrator and relay to bulletproof connectivity for your online multiplayer games, written in nothing but [Blood](https://github.com/anomalyco/blood): one static binary under 1 MB, no dependencies.

## ✨ Highlights

| | Node original | noray-go | noray-blood |
|---|---|---|---|
| Docker image | 489 MB | 8.8 MB | **1.4 MB** |
| Idle memory | 20.3 MiB | 10.1 MiB | **1.4 MiB** |
| 20 000 held hosts | 85.2 MiB | 47.3 MiB | **11.2 MiB** |
| 900k packets/s on four CPUs: loss, median latency | can't | 11.8%, 10.2 ms | **1.7%, 1.4 ms** |
| Relay over its bandwidth limit | process crashes | drops the packets | drops the packets |

It relays on as many threads as it has CPUs, and takes up to 32 packets per system call. [What that gains](#threads-against-go), and [where Go is still ahead](#where-blood-is-not-better).

## 🧭 Why orchestration

If you're already familiar with the topic, noray can help with NAT punchthrough.

If you're not familiar with the issue, read Keith Johnston's [article](https://keithjohnston.wordpress.com/2014/02/17/nat-punch-through-for-multiplayer-games/) on the topic. In short:

* Most PCs online are behind a router
* Routers only allow traffic to your PC if it's in response to something you sent
* So if you host an online game, people won't be able to connect to your PC
* NAT punchthrough is both parties sending traffic to each other: the first packets fail, the next ones succeed because each router now sees outgoing traffic

*noray* helps by orchestrating the NAT punchthrough process 🔥

## 🔁 Why relaying

Even NAT punchthrough is not always viable, depending on your players' NAT setup. To make sure players can always connect, *noray* can act as a relay 🔥

*noray* dedicates a specific UDP port to each player, at which others can send data to them. Any data incoming on this dedicated port is transmitted as-is to the appropriate player.

*NOTE:* Relaying only supports UDP traffic.

## 📦 Dependencies

* [Blood](https://github.com/anomalyco/blood) 0.0.26, to build from source (on Linux also `clang` and `lld`)
* Or just Docker: the image has no runtime dependencies (`FROM scratch`)

## 🛠️ Installation

```sh
git clone https://github.com/Blankeos/noray-blood
cd noray-blood
make build          # ./build/noray
```

## ▶️ Usage

```sh
./build/noray
```

```sh
printf 'register-host\n' | nc -w1 localhost 8890
# set-oid TWmoTe-qqbUShZcU8Qlrx
# set-pid 2x0GPldCX...
```

Upon startup the application allocates all the configured ports and starts listening. Logs are written to stdout as pino-style JSON lines. `SIGTERM` and `SIGINT` shut down gracefully.

Ports (all configurable):

* TCP **8890** for clients to register and request connections
* UDP **8809** for the remote address registrar
* UDP **49152-51200** for relays (make sure Docker maps the same range)
* HTTP **8891** for Prometheus metrics at `/metrics`

## ⚙️ Configuration

Environment variables (or a `.env` in the working directory), identical to the original:

| Variable | Default | |
|---|---|---|
| `NORAY_OID_LENGTH` / `NORAY_OID_CHARSET` | `21` / nanoid URL alphabet | open id (share code) |
| `NORAY_ENABLE_WORDS_OID` / `NORAY_WORDS_OID_LENGTH` | `false` / `3` | word codes like `FalconTimberYolk` |
| `NORAY_PID_LENGTH` / `NORAY_PID_CHARSET` | `128` / URL alphabet | private id |
| `NORAY_SOCKET_HOST` / `NORAY_SOCKET_PORT` | `0.0.0.0` / `8890` | TCP commands |
| `NORAY_HTTP_HOST` / `NORAY_HTTP_PORT` | `0.0.0.0` / `8891` | metrics |
| `NORAY_UDP_REGISTRAR_PORT` | `8809` | UDP registrar |
| `NORAY_UDP_RELAY_PORTS` | `49152-51200` | relay ports: `2048`, `2048-2051`, `2048+3`, comma separated |
| `NORAY_UDP_RELAY_TIMEOUT` | `30s` | free relays idle this long |
| `NORAY_UDP_RELAY_CLEANUP_INTERVAL` | `30s` | how often to check |
| `NORAY_UDP_RELAY_MAX_INDIVIDUAL_TRAFFIC` | `128kb` | bytes/s per relay (`kb` = 1024 bytes) |
| `NORAY_UDP_RELAY_MAX_GLOBAL_TRAFFIC` | `1gb` | bytes/s for all relays |
| `NORAY_UDP_RELAY_TRAFFIC_INTERVAL` | `100ms` | bandwidth limiter time slice |
| `NORAY_UDP_RELAY_MAX_LIFETIME_DURATION` | `4hr` | block relays older than this |
| `NORAY_UDP_RELAY_MAX_LIFETIME_TRAFFIC` | `4gb` | block relays after this many bytes |
| `NORAY_UDP_RELAY_WAIT_FOR_PEER` | `false` | relay to an address only once it has sent to the sender's relay port (from noray-go, see below) |
| `NORAY_LOGLEVEL` | `info` | `silent trace debug info warn error fatal` |

`NORAY_UDP_RELAY_WAIT_FOR_PEER`: both sides of a relay start sending when Noray answers `connect-relay`. Some home routers block a remote endpoint for good once a packet from it arrives before they have sent to it, so if one side is late by more than the relay's one-way trip (a slow frame, a resent TCP reply), the early side's packets arrive first and that relay never carries anything either way. With this on, a packet is relayed to an address only once that address has sent to the sender's relay port; until then it is dropped (`noray_relay_held_count`). Every router then sees its own packet first. Protocols that resend their first packets (ENet does) lose nothing; a one-shot packet sent before the other side has spoken is lost, which is why it is off by default (the original relays at once).

Sizes are bytes in powers of 1024 (`1Gb` = 1 GiB of bytes, not a gigabit); durations take `us ms s m h hr d w mo yr`. Logs are pino-style JSON lines on stdout.

### 🐳 Usage with Docker

```sh
docker build --load -t noray-blood .
docker run --rm -p 8890:8890 -p 8809:8809/udp -p 8891:8891 \
  -p 49152-51200:49152-51200/udp noray-blood
```

Multi-stage build, static musl binary, final image `FROM scratch`, runs as nobody.

## 📖 Documentation

The full wire behaviour, quirks included, is in [docs/protocol.md](docs/protocol.md). The decisions behind this port:

* [Pure Blood](docs/adr/0001-pure-blood.md): what was ported, and how
* [One event loop](docs/adr/0002-one-event-loop.md): how it began, on one thread
* [Relay threads](docs/adr/0004-relay-threads.md): how several threads share the relays without a lock per packet
* [How the benchmark measures](docs/adr/0003-benchmark-method.md)

### Protocol

Data is transmitted over TCP as newline-separated strings. Each line starts with a command, a space, and the rest of the line is data. Example:

```
connect-relay host-1
```

The protocol has no concept of replies, threads or correspondences. Think of it as a dumbed-down RPC without return values.

### Flows

#### Host registration

Each player first registers as a host (clients too) by sending `register-host` over TCP. *noray* replies with the host's OpenID and PrivateID:

```
set-oid [openid]
set-pid [privateid]
```

These IDs are needed for any later exchange. Don't forget to end your messages with a newline!

#### Remote address registration

To orchestrate connections, *noray* needs each host's external address. Create a UDP socket and send the host's PrivateID to the registrar port. This is idempotent: send multiple packets until you get a reply. On success the reply is `OK`, otherwise an error message.

#### Connecting

Connecting can be attempted via NAT punchthrough or relay. Since the relay ports are limited, prefer punchthrough whenever possible. You need the target host's OpenID (sharing it is up to you), then send one of:

```
connect [openid]
connect-relay [openid]
```

The server replies with the same command: the target address and port for punchthrough (`connect 87.53.78.15:55759`), or the relay port on the *noray* server itself (`connect-relay 49178`). Both parties receive the appropriate command, and should then attempt a UDP handshake with each other.

## 🧪 Tests

| | |
|---|---|
| `make test` | 80 unit tests: all 58 of noray-go's, ported one for one, and 22 more |
| `make conformance` | noray-go's black-box suite (`conformance/`), its tests unchanged: 5 end-to-end tests of the original and 21 compatibility checks |
| `make robustness` | the same suite with the 3 inputs that crash the original |
| `make stress` | hostile and broken clients: random bytes, oversized commands, half-open and slow clients, no relay ports left, thousands of connections, no descriptors left |
| `make soak` | four minutes of short games, watching memory and descriptors (Linux) |

The same suites against every server, in Linux containers:

| Check | Node (1.5.1) | noray-go | noray-blood |
|---|---|---|---|
| Conformance | 26/26 | 26/26 | 26/26 |
| Robustness | 0/3, the process crashes | 3/3 | 3/3 |
| `docker stop` | ignores SIGTERM, killed after 10 s | exits 0 | exits 0 |

noray has since moved to Bun and changed some replies, so its 1.5.7 passes 17 of the 26 conformance checks. noray-go and noray-blood both follow 1.5.1.

## 📊 Performance

Original 1.5.1 on Node 22, noray-go and noray-blood, each in a local container limited to **1 CPU and 256 MB**, same config, load from noray-go's own load generator in another container (rooms of 1 host + 5 clients, 60-200 byte packets both ways). All three were measured again for this table, taking turns; medians of 3 to 5 runs. Method: [docs/adr/0003-benchmark-method.md](docs/adr/0003-benchmark-method.md). Every run, with its spread: [bench/results/mac](bench/results/mac/summary.md).

**This is Docker's Linux VM on a Mac** (Apple M6), and the Mac was busy with other work (load 11 to 48 on 12 cores). Compare the columns; don't read them as what your server will do.

| | Node | Go | Blood |
|---|---|---|---|
| Image size | 489 MB | 8.8 MB | **1.4 MB** |
| Startup (container start to TCP ready, 2049 relay ports) | 256 ms | 61 ms | 51 ms (tie with Go: 38-86 vs 54-68) |
| Idle, default config: memory / CPU | 20.3 MiB / 1.0% | 10.1 MiB / 0.0% | **0.4 MiB** / 0.0% |
| 20 000 registered hosts holding TCP: memory | 85.2 MiB | 47.3 MiB | **11.2 MiB** |
| Register 20 000 hosts (64 in parallel) | 2.46 s | 0.98 s | 0.82 s (tie with Go: 0.81-0.84 vs 0.77-1.36) |
| 10 rooms x 6 @ 30 Hz (3 k pkt/s): CPU, latency p50 / p99 | 12.0%, 0.25 / 0.9 ms | 4.7%, 0.08 / 0.3 ms | **2.3%**, 0.06 / 0.2 ms (latency: tie with Go) |
| 100 rooms x 6 @ 30 Hz (30 k pkt/s): CPU, latency p50 / p99 | 85%, 2.3 / 23 ms | 28%, 0.17 / 1.3 ms | **16%**, 0.17 / 1.1 ms (latency: tie with Go) |
| 500 rooms x 6 @ 30 Hz (150 k pkt/s): loss, CPU | 92%, 83% | 0%, 100% | 0%, **74%** |
| ... latency p50 / p99 | 5 s / 6.7 s | 8.8 / 70 ms | **2.2** / 83 ms (p99: no winner, 29-185 vs 60-73) |
| Capacity, 50 rooms (highest rate with <= 1% loss) | 50 k pkt/s | 320 k pkt/s | 320 k pkt/s (tie) |
| CPU per relayed packet at 240 k pkt/s | can't | 4.1 µs | **2.9 µs** |
| Latency p50 at 200 k pkt/s | can't | 0.30 ms | 0.55 ms (Go ahead, ranges overlap: 0.25-0.53 vs 0.31-0.71) |
| Default limits, 1000-1200 byte packets @ 30 Hz (host relay > 128 KB/s) | **crashed 3/3** | kept running, dropped 18% | kept running, dropped 18% |

### Threads against Go

The tables above and below are from before the relays had threads. This is what those changed: 50 rooms of 6 players at rising rates, each server in turn, medians of two short runs in Docker's Linux VM on the same busy Mac. The runs differ a lot with what else the Mac was doing, so read small differences as ties. Every run: [bench/results/mac/threads.txt](bench/results/mac/threads.txt).

| CPUs | Packets/s | Go: loss, p50 | One thread | Threads |
|---|---|---|---|---|
| 1 | 320 k | 0.1%, 3.8 ms | 0%, 0.88 ms | 0%, **0.26 ms** |
| 1 | 480 k | 11.3%, 21 ms | 13.6%, 1.9 ms | **2.8%**, 7.3 ms |
| 1 | 700 k | 33.1%, 55 ms | 25.8%, 69 ms | **17.0%**, 22 ms |
| 2 | 320 k | 0%, 0.32 ms | 0%, 0.43 ms | 0%, **0.20 ms** |
| 2 | 700 k | 0%, 0.29 ms | 0%, 1.25 ms | 0%, **0.08 ms** |
| 2 | 900 k | 0%, 0.72 ms | 21.2%, 2.5 ms | 0%, **0.09 ms** |
| 4 | 320 k | 0%, 0.46 ms | 0%, 0.24 ms | 0%, **0.10 ms** |
| 4 | 700 k | 1.8%, 2.3 ms | 0.2%, 1.2 ms | **0.1%, 0.47 ms** |
| 4 | 900 k | 11.8%, 10 ms | 21.2%, 2.5 ms | **1.7%, 1.4 ms** |

None of the 90 measurements had a packet overtaken by a later one of the same flow.

### On an idle Linux machine

The same benchmark on GitHub's runners (4 virtual CPUs, x86, nothing else running), medians of 5 runs, with the original as it is today (1.5.7, on Bun) as a fourth server. The processor differs between scenarios, so compare within a row. Every run: [bench/results/github](bench/results/github/summary.md).

| | Node | Bun | Go | Blood |
|---|---|---|---|---|
| Image size | 256 MB | 322 MB | 6.6 MB | **0.9 MB** |
| Startup | 406 ms | 228 ms | 152 ms | **116 ms** |
| Idle memory | 25.0 MiB | 18.4 MiB | 15.5 MiB | **6.1 MiB** |
| 20 000 held hosts: memory | 175.7 MiB | 183.6 MiB | 134.1 MiB | **98.3 MiB** |
| 100 rooms x 6 @ 30 Hz: loss, CPU | 42%, 100% | 0%, 63% | 0%, 45% | 0%, **31%** |
| ... latency p50 / p99 | 454 ms / 13 s | 0.36 / 1.1 ms | **0.14** / 0.51 ms | 0.15 / **0.43** ms |
| 500 rooms x 6 @ 30 Hz, more than any of them can do here | stops | stops | stops | keeps running, loses 41% |
| Capacity, one CPU | 20 k pkt/s | 80 k pkt/s | 120 k pkt/s | 120 k pkt/s |
| CPU at 100 k pkt/s | can't | 99%, loses 8% | 91% | **78%** |
| **Two CPUs**, 100 k pkt/s | stops | loses 49% | **0% loss** | loses 20% |

"Stops" means that the server process was gone. The likely reason is the 256 MB limit: packets waiting in the kernel count towards it, and Blood's container was measured at 512 MiB in that run, so its survival is luck as much as merit. Bun's startup time is flattering: it accepts connections before its relay ports are open.

### Where Blood is not better

- **CPU time at a light load with two CPUs or more.** Waking several threads costs more than keeping one awake: at 100 k packets/s on four CPUs, 80% of a core against Go's 76% and 45% for one thread. At 320 k on two, 102% against Go's 82%.
- **The slowest packets, sometimes.** At 320 k packets/s on two CPUs, one of two runs had a p99 of 21 ms, where Go had 3 ms.
- **One CPU, pushed past its limit.** In the quieter of the two rounds the version with one thread carried 700 k packets/s without loss, and the threads lost 3.5%.

Run it yourself (builds images locally, never pushes):

```sh
NORAY_NODE_SRC=/path/to/foxssake/noray NORAY_GO_SRC=/path/to/noray-go make bench
```

## 📜 License

*noray-blood* is licensed under the [MIT license](LICENSE), like the original. Noray is by Tamás Gálffy ([foxssake/noray](https://github.com/foxssake/noray)); the protocol, behaviour, word list and tests this port follows are his. Also see [netfox](https://github.com/foxssake/netfox), the Godot addon collection that uses noray.
