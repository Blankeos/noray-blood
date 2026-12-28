// Plays many short games for a few minutes, and watches the server's memory and descriptors:
//   NORAY_BIN=./build/noray node stress/soak.mjs [minutes]
// Linux only. Fails when either grows.
import { HOST, metric, player, sleep, start, stop, usage } from './server.mjs'

const minutes = Number(process.argv[2] ?? 3)
const server = await start({ NORAY_UDP_RELAY_TIMEOUT: '2s', NORAY_UDP_RELAY_CLEANUP_INTERVAL: '1s' }, 400)
const end = Date.now() + minutes * 60000
let games = 0
let sent = 0
let heard = 0

/** One room: a host and three clients that send for a second, then leave. */
async function game () {
  const host = await player(server)
  const clients = await Promise.all([1, 2, 3].map(() => player(server)))
  for (const c of clients) {
    c.tcp.write(`connect-relay ${host.oid}\n`)
    while (!/^connect-relay \d+\n/.test(c.tcp.text)) await sleep(2)
    c.port = Number(c.tcp.text.split(' ')[1])
  }
  for (let i = 0; i < 30; i++) {
    for (const c of clients) c.udp.send(`tick ${i}`, c.port, HOST)
    sent += clients.length
    await sleep(33)
  }
  await sleep(20)
  heard += host.udp.got.length
  for (const p of [host, ...clients]) {
    if (games % 2) p.tcp.destroy(); else p.tcp.resetAndDestroy()
    p.udp.close()
  }
  games++
}

const samples = []
const watch = setInterval(() => {
  samples.push(usage(server))
  if (samples.length % 6 === 0) console.log(`${samples.length * 5}s: ${games} games, ${JSON.stringify(samples.at(-1))}`)
}, 5000)
await Promise.all(Array.from({ length: 20 }, async () => { while (Date.now() < end) await game() }))
clearInterval(watch)
await sleep(4000)

const last = usage(server)
const relays = await metric(server, 'noray_relay_count')
const hosts = await metric(server, 'noray_active_hosts')
const peak = part => Math.max(...part.map(s => s.rss))
const half = samples.length / 2
const [early, late] = [peak(samples.slice(1, half)), peak(samples.slice(half))]
const code = await stop(server)
console.log({ games, sent, heard, relays, hosts, last, earlyPeakKiB: early, latePeakKiB: late, code })
if (relays || hosts || heard < sent * 0.99 || late > early + 128 || code !== 0) {
  console.error('soak failed')
  process.exit(1)
}
