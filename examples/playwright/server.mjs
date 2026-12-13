import { createServer } from 'node:http';
import { host, origin, port } from './endpoint.mjs';

createServer((_request, response) => {
  response.end('ready');
}).listen(port, host, () => console.log(`Listening on ${origin}`));
