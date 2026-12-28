// What a hostile or broken client can do, against a server of its own:
//   NORAY_BIN=./build/noray node --test stress/stress.test.mjs
import assert from 'node:assert'
import { randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import { dial, HOST, join, metric, player, sleep, start, stop, udp, until, usage } from './server.mjs'

const linux = process.platform === 'linux'

describe('Stress', { concurrency: false }, () => {
  let server
  before(async () => { server = await start() })
  after(async () => { assert.equal(await stop(server), 0) })

  /** The server still registers hosts, and forgot the test's own. */
  async function healthy () {
    const p = await join(server)
    p.tcp.destroy()
    await until(async () => await metric(server, 'noray_active_hosts') === 0, 'hosts to go')
  }

  const overflows = () => server.log.split('Command buffer overflow').length - 1

  /** Sends more than a reader holds, and waits until the server threw it away. */
  async function overflow (c) {
    const before = overflows()
    c.write('x'.repeat(20000))
    await until(() => overflows() > before, 'the warning')
    await sleep(20)
  }

  it('drops malformed commands and keeps the connection', async () => {
    const c = await dial(server.ports.tcp)
    const bad = ['\n', '\n\n\n', '"never closed\n"\n', '\\', '\\\n\n', '?\n', '!\n', '.\n', '|\n', '|x\n',
      'connect\n', 'connect \n', 'connect ""\n', 'connect "\\n"\n', 'connect.1 x\n', 'connect!1\n', 'connect|1\n',
      'connect a=b c=d\n', 'connect-relay ' + 'x'.repeat(16000) + '\n', '\0\0\0\n', '\xff\xfe\n']
    for (const line of bad) c.write(Buffer.from(line, 'latin1'))
    c.write('\nregister-host\n')
    await until(() => c.text.includes('set-pid '), 'ids after nonsense')
    c.destroy()
    // The header of a raw command without a size: the reader waits for its bytes until it is full.
    const raw = await dial(server.ports.tcp)
    raw.write('\r\n\rraw x\n\rraw -1\n\rraw 99999999999999999999\nregister-host\n')
    await sleep(50)
    assert.equal(raw.text, '')
    await overflow(raw)
    raw.write('\nregister-host\n')
    await until(() => raw.text.includes('set-pid '), 'ids after a raw command')
    raw.destroy()
    await healthy()
  })

  it('survives random bytes on every port', async () => {
    const s = await udp()
    for (let i = 0; i < 200; i++) {
      const junk = randomBytes(1 + i * 7)
      s.send(junk, server.ports.registrar, HOST)
      s.send(junk, server.ports.registrar + 1, HOST)
      if (i % 10 === 0) {
        for (const port of [server.ports.tcp, server.ports.http]) (await dial(port)).end(junk)
      }
    }
    s.send('', server.ports.registrar, HOST)
    s.send(Buffer.alloc(9000), server.ports.registrar, HOST)
    await sleep(100)
    s.close()
    await healthy()
  })

  it('forgets an oversized command, then goes on', async () => {
    const c = await dial(server.ports.tcp)
    await overflow(c)
    c.write('\nregister-host\n')
    await until(() => c.text.includes('set-pid '), 'ids')
    c.destroy()
    await healthy()
  })

  it('runs commands that arrive one byte at a time', async () => {
    const c = await dial(server.ports.tcp)
    c.setNoDelay(true)
    for (const b of 'register-host\n') {
      c.write(b)
      await sleep(2)
    }
    await until(() => c.text.includes('set-pid '), 'ids')
    c.destroy()
    await healthy()
  })

  it('answers a client that closed its side, and lets go of it', async () => {
    const c = await dial(server.ports.tcp)
    c.end('register-host\n')
    await until(() => c.text.includes('set-pid '), 'ids')
    await healthy()
  })

  it('drops a client that never reads, and serves the others', async () => {
    const slow = await dial(server.ports.tcp)
    slow.pause()
    // Each command is answered with about 160 bytes, which pile up: first in the system's
    // buffers, then in the server's. No more than a reader holds may be on its way at once.
    const line = 'register-host\n'.repeat(1000)
    let most = 0
    await until(async () => {
      slow.write(line)
      await sleep(2)
      const hosts = await metric(server, 'noray_active_hosts')
      most = Math.max(most, hosts)
      return hosts < most
    }, 'the slow client to be dropped', 20000)
    const other = await join(server)
    other.tcp.destroy()
    // Its hosts are forgotten, although it never closed the connection.
    await healthy()
    slow.destroy()
  })

  it('says no when the relay ports run out, and has them again later', async () => {
    const small = await start({ NORAY_UDP_RELAY_TIMEOUT: '1s', NORAY_UDP_RELAY_CLEANUP_INTERVAL: '200ms' }, 3)
    const host = await player(small)
    const clients = []
    for (let i = 0; i < 3; i++) clients.push(await player(small))
    const answers = []
    for (const c of clients) {
      c.tcp.write(`connect-relay ${host.oid}\n`)
      answers.push(await until(() => /^connect-relay ?(\d*)\n/.exec(c.tcp.text), 'an answer'))
    }
    assert.deepEqual(answers.map(a => a[1] !== ''), [true, true, false])
    assert.equal(await metric(small, 'noray_relay_count'), 3)
    await until(async () => await metric(small, 'noray_relay_count') === 0, 'relays to expire')
    clients[2].tcp.text = ''
    clients[2].tcp.write(`connect-relay ${host.oid}\n`)
    await until(() => /^connect-relay \d+\n/.test(clients[2].tcp.text), 'a port')
    for (const p of [host, ...clients]) {
      p.tcp.destroy()
      p.udp.close()
    }
    assert.equal(await stop(small), 0)
  })

  it('serves metrics to slow, pipelining and silent visitors', async () => {
    const silent = await dial(server.ports.http)
    const slow = await dial(server.ports.http)
    slow.write('GET /metrics HT')
    await sleep(50)
    slow.write('TP/1.1\r\nHost: x\r\n\r\n')
    const many = await dial(server.ports.http)
    many.write([
      'GET /metrics HTTP/1.1\r\nHost: x\r\n\r\n',
      'POST /metrics HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\n\r\nabc',
      'HEAD /metrics HTTP/1.1\r\nHost: x\r\n\r\n',
      'GET /x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
    ].join(''))
    await until(() => many.closed || many.readableEnded, 'the end')
    assert.deepEqual(many.text.match(/HTTP\/1.1 \d+/g), ['HTTP/1.1 200', 'HTTP/1.1 200', 'HTTP/1.1 200', 'HTTP/1.1 404'])
    await until(() => slow.text.includes('noray_remote_registrar_repeat '), 'the page')
    const huge = await dial(server.ports.http)
    huge.write('GET / HTTP/1.1\r\nX: ' + 'y'.repeat(40000))
    await until(() => huge.text.startsWith('HTTP/1.1 400'), 'a refusal')
    silent.destroy()
    slow.destroy()
    await healthy()
  })

  it('gives back everything after thousands of connections', { skip: !linux }, async () => {
    const round = async n => {
      for (let i = 0; i < n; i += 50) {
        await Promise.all(Array.from({ length: 50 }, async (_, k) => {
          const c = await dial(server.ports.tcp)
          c.write('register-host\n')
          // Some leave politely after their answer, and some just vanish.
          if (k % 2 === 0) await until(() => c.text.includes('set-pid '), 'ids')
          if (k % 4 === 0) c.end(); else c.resetAndDestroy()
        }))
      }
      await healthy()
      return usage(server)
    }
    const first = await round(2000)
    const last = await round(4000)
    assert.equal(last.fds, first.fds)
    assert.ok(last.rss <= first.rss + 256, `memory grew from ${first.rss} to ${last.rss} KiB`)
  })

  it('keeps serving when it runs out of descriptors', { skip: !linux }, async () => {
    const { execFileSync } = await import('node:child_process')
    const { fds } = usage(server)
    execFileSync('prlimit', ['--pid', String(server.pid), `--nofile=${fds + 20}`])
    const all = []
    for (let i = 0; i < 60; i++) all.push(await dial(server.ports.tcp))
    await until(() => server.log.includes('Listen socket encountered an error!'), 'the error')
    for (const c of all) c.destroy()
    await healthy()
    assert.equal(usage(server).fds, fds)
  })
})
