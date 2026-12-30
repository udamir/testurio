import { createServer } from 'node:net';
import { createInterface } from 'node:readline';

const mode = process.argv[2] ?? '';
if (mode === 'no-ready') { console.log('loading'); setInterval(() => {}, 1000); }
else if (mode === 'early') { console.log('config is missing'); process.exit(2); }
else {
  const server = createServer((socket) => socket.on('data', (bytes) => { console.log(`got ${bytes}`); socket.end('ok'); }));
  server.listen(0, '127.0.0.1', () => console.log(`listening on ${server.address().port}`));
  createInterface({ input: process.stdin }).on('line', (command) => {
    if (command.startsWith('say ')) console.log(command.slice(4));
    if (command.startsWith('exit ')) process.exit(Number(command.slice(5)));
  });
  if (mode === 'stubborn') process.on('SIGTERM', () => console.log('not now'));
  if (mode === 'chatty') process.on('SIGTERM', () => { console.log('bye'); console.log('bye again'); process.exit(0); });
}
