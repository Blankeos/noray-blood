# noray-blood

> [!NOTE]
> **This is a Blood port of [Noray](https://github.com/foxssake/noray) by [Tamás Gálffy / foxssake](https://github.com/foxssake).**
> The protocol, behaviour, word list and tests come from the original (MIT), by way of its Go port, [noray-go](https://github.com/Blankeos/noray-go). noray-blood is a drop-in replacement for both: same TCP commands, same UDP registrar and relays, same `NORAY_*` config, same Prometheus metrics, same JSON logs.

A simple connection orchestrator and relay to bulletproof connectivity for your online multiplayer games, written in nothing but [Blood](https://github.com/anomalyco/blood): one static binary under 1 MB, no dependencies.

<!-- highlights -->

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

* [Blood](https://github.com/anomalyco/blood) 0.0.25, to build from source (on Linux also `clang` and `lld`)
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
* [One event loop](docs/adr/0002-one-event-loop.md): why one thread, and what that costs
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

<!-- performance -->

## 📜 License

*noray-blood* is licensed under the [MIT license](LICENSE), like the original. Noray is by Tamás Gálffy ([foxssake/noray](https://github.com/foxssake/noray)); the protocol, behaviour, word list and tests this port follows are his. Also see [netfox](https://github.com/foxssake/netfox), the Godot addon collection that uses noray.
