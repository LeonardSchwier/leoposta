import net from 'node:net'

const [listenArg, targetArg] = process.argv.slice(2)
const listenPort = Number(listenArg)
const targetPort = Number(targetArg)
if (!Number.isInteger(listenPort) || !Number.isInteger(targetPort)) {
  console.error('usage: tcp-proxy.mjs <listen-port> <target-port>')
  process.exit(2)
}

net.createServer((client) => {
  const upstream = net.connect({ host: '127.0.0.1', port: targetPort })
  const close = () => { client.destroy(); upstream.destroy() }
  client.on('error', close).on('close', close)
  upstream.on('error', close).on('close', close)
  client.pipe(upstream)
  upstream.pipe(client)
}).listen(listenPort, '127.0.0.1', () => console.log(`listening on ${listenPort}`))
