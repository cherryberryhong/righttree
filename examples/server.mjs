import { createServer } from 'node:http';

// Both fixture servers deliberately give an identical response.
// Optional arguments: HOST PORT. The default is an ephemeral IPv4 loopback port.
const [host = '127.0.0.1', port = '0'] = process.argv.slice(2);
const server = createServer((_, res) => res.end('ready'));
process.on('disconnect', () => {
  server.close();
  server.closeAllConnections();
});
server.once('error', () => process.exit(1));
server.listen(Number(port), host, () => process.send(server.address().port));
