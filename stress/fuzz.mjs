// Throws odd lines, requests and datagrams at a server for a while; it must outlive them.
//   NORAY_BIN=$PWD/build/noray node stress/fuzz.mjs [seconds]
import assert from 'node:assert'
import { dial, HOST, join, start, stop, udp } from './server.mjs'

const PIECES = ['"', '\\', ' ', '\r', '\n', '\n', '?', '.', '!', '|', '=', ':', '/', '-1', '7', 'é', '漢', '😀', '\0',
  'connect', 'connect-relay', 'register-host', 'GET ', ' HTTP/1.1', '\r\n', '\r\n\r\n', 'Content-Length: ', '/metrics']
const pick = n => Math.floor(Math.random() * n)
const junk = () => Buffer.concat(Array.from({ length: 1 + pick(400) }, () =>
  pick(5) === 0 ? Buffer.from([pick(256)]) : Buffer.from(PIECES[pick(PIECES.length)])))

const server = await start({ NORAY_LOGLEVEL: 'trace' })
let dead = false
server.exit.then(() => { dead = true })
const socket = await udp()
const end = Date.now() + 1000 * Number(process.argv[2] ?? 10)
let sent = 0
while (Date.now() < end && !dead) {
  await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const c = await dial(i % 4 === 0 ? server.ports.http : server.ports.tcp).catch(() => null)
    if (!c) return
    for (let k = 0; k < 5; k++) {
      c.write(junk())
      socket.send(junk(), server.ports.registrar + pick(3), HOST)
      sent += 2
    }
    c.end()
    await new Promise(resolve => { c.on('close', resolve); setTimeout(resolve, 200) })
    c.destroy()
  }))
  server.log = ''
  // Slower than the system runs out of ports for closed connections.
  await new Promise(resolve => setTimeout(resolve, 20))
}
assert.ok(!dead, 'the server died')
const last = await join(server)
last.tcp.destroy()
socket.close()
assert.equal(await stop(server), 0)
console.log(`${sent} pieces of junk, and it still registers hosts`)
