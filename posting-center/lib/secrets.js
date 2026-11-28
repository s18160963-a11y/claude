// Sign-in tokens never go in the database or in chat.
// On the Mac they are kept in the login Keychain using Apple's own `security`
// tool, under the service name "Aplyxa Posting Center". In tests, a memory-only
// store is used instead.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SERVICE = 'Aplyxa Posting Center';

export class KeychainSecrets {
  async get(name) {
    try {
      const { stdout } = await run('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
      return stdout.replace(/\n$/, '');
    } catch { return null; }
  }
  async set(name, value) {
    // The value goes to Apple's tool through its input, not its arguments, so
    // it never shows up in the Mac's list of running programs. -U updates an
    // existing item.
    const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    if (/[\r\n]/.test(value)) throw new Error('A secret cannot contain line breaks');
    await new Promise((resolve, reject) => {
      const p = spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => (code === 0 && !err.trim() ? resolve() : reject(new Error('Keychain save failed: ' + err.trim()))));
      p.stdin.end(`add-generic-password -U -s ${q(SERVICE)} -a ${q(name)} -w ${q(value)}\n`);
    });
  }
  async delete(name) {
    try { await run('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', name]); } catch {}
  }
}

export class MemorySecrets {
  constructor() { this.m = new Map(); }
  async get(n) { return this.m.has(n) ? this.m.get(n) : null; }
  async set(n, v) { this.m.set(n, v); }
  async delete(n) { this.m.delete(n); }
}

export function defaultSecrets() {
  return process.platform === 'darwin' ? new KeychainSecrets() : new MemorySecrets();
}

// Names of the secrets the app keeps.
export const SECRET = {
  igToken: 'instagram.accessToken',
  ttAccess: 'tiktok.accessToken',
  ttRefresh: 'tiktok.refreshToken',
  ttClientSecret: 'tiktok.clientSecret',
  blobToken: 'vercel.blobToken',
  waitlistToken: 'waitlist.readToken',
};
