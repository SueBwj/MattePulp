import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const reading = readFileSync(new URL('./reading.html', import.meta.url));
const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(reading);
});
server.listen(0, '127.0.0.1', () => {
  writeFileSync(process.argv[2], String(server.address().port));
});
