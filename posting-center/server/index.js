// Starts the app without the Mac window (for testing, or to open in Chrome).
//   node server/index.js
// Prints the address to open, including the one-time key.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { createApp } from './app.js';
import { defaultSecrets } from '../lib/secrets.js';

const here = dirname(fileURLToPath(import.meta.url));
const social = process.env.APLYXA_SOCIAL || join(homedir(), 'Claude', 'aplyxa-social');
const app = createApp({
  dataDir: process.env.PC_DATA || join(here, '..', 'data'),
  secrets: defaultSecrets(),
  port: Number(process.env.PC_PORT || 47615),
  watchDirs: [join(social, '2 Videos to post'), join(social, 'higgsfield')].filter(existsSync),
  key: process.env.PC_KEY || undefined,
});
await app.listen();
console.log(`Aplyxa Posting Center: http://127.0.0.1:${app.port}/#k=${app.key}`);
