// Starts the server under test, and talks to it.
import { spawn } from 'node:child_process'
import dgram from 'node:dgram'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'

export const HOST = '127.0.0.1'
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let nextPort = 21000 + (process.pid % 200) * 40

/** A server of its own on throwaway ports. NORAY_BIN names the binary. */
export async function start (env = {}, relayPorts = 16) {
  const base = nextPort
  nextPort += relayPorts + 8
  const ports = { tcp: base, http: base + 1, registrar: base + 2 }
  const child = spawn(process.env.NORAY_BIN ?? './build/noray', [], {
    cwd: '/tmp',
    env: {
      NORAY_SOCKET_HOST: HOST,
      NORAY_HTTP_HOST: HOST,
      NORAY_SOCKET_PORT: ports.tcp,
      NORAY_HTTP_PORT: ports.http,
      NORAY_UDP_REGISTRAR_PORT: ports.registrar,
      NORAY_UDP_RELAY_PORTS: `${base + 3}-${base + 2 + relayPorts}`,
      NORAY_LOGLEVEL: 'warn',
      ...env
    },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const server = { child, ports, pid: child.pid, log: '', exit: once(child, 'exit') }
  child.stdout.on('data', d => { server.log += d })
  for (let i = 0; i < 200; i++) {
    try {
      const s = await dial(ports.tcp)
      s.destroy()
      return server
    } catch { await sleep(10) }
  }
  throw new Error('the server did not start: ' + server.log)
}

/** Stops the server and answers its exit code. */
export async function stop (server) {
  server.child.kill('SIGTERM')
  const [code] = await server.exit
  return code
}

export async function dial (port) {
  const s = net.connect({ port, host: HOST })
  await once(s, 'connect')
  s.on('error', () => {})
  s.text = ''
  s.setEncoding('utf8')
  s.on('data', d => { s.text += d })
  return s
}

/** Waits until `check` answers something true. */
export async function until (check, what, ms = 5000) {
  const end = Date.now() + ms
  for (;;) {
    const got = await check()
    if (got) return got
    if (Date.now() > end) throw new Error('timed out: ' + what)
    await sleep(5)
  }
}

/** Registers a host on a new connection. */
export async function join (server) {
  const tcp = await dial(server.ports.tcp)
  tcp.write('register-host\n')
  const ids = await until(() => /^set-oid (\S+)\nset-pid (\S+)\n/.exec(tcp.text), 'ids')
  tcp.text = ''
  return { tcp, oid: ids[1], pid: ids[2] }
}

export async function udp () {
  const s = dgram.createSocket('udp4')
  s.bind(0, HOST)
  await once(s, 'listening')
  s.got = []
  s.on('message', (msg, from) => s.got.push({ text: msg.toString(), port: from.port }))
  return s
}

/** Registers a host with a public address. */
export async function player (server) {
  const p = await join(server)
  p.udp = await udp()
  p.udp.send(p.pid, server.ports.registrar, HOST)
  await until(() => p.udp.got.length > 0, 'OK')
  p.udp.got = []
  return p
}

export async function metric (server, name) {
  const res = await fetch(`http://${HOST}:${server.ports.http}/metrics`)
  const line = (await res.text()).split('\n').find(l => l.startsWith(name + ' '))
  return line && Number(line.split(' ')[1])
}

/** Resident memory in KiB and open descriptors. Linux only. */
export function usage (server) {
  const status = fs.readFileSync(`/proc/${server.pid}/status`, 'utf8')
  return {
    rss: Number(/VmRSS:\s+(\d+)/.exec(status)[1]),
    fds: fs.readdirSync(`/proc/${server.pid}/fd`).length
  }
}
