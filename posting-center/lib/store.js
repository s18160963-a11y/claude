// A small JSON database kept in one file. Writes go to a temporary file first
// and are then renamed over the real one, so a crash never leaves half a file.
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const EMPTY = () => ({
  version: 1,
  media: [],     // videos, clips, sounds, images in the library
  posts: [],     // one post = one video going to one platform
  metrics: [],   // snapshots of numbers per post over time
  waitlist: [],  // daily sign-up counts per source
  log: [],       // what the app did and when (approvals, sends, errors)
  settings: {
    postingEnabled: false, // master switch. Nothing can be sent while this is off.
    instagram: { apiVersion: 'v25.0', userId: null, username: null },
    tiktok: { clientKey: null, redirectPort: 47615, openId: null, username: null },
    blob: { storeName: null },
    waitlist: { source: null },
  },
});

export class Store {
  constructor(dataDir) {
    this.dir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'db.json');
    this.data = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : EMPTY();
    // Fill in anything a newer version added, without touching saved values.
    const base = EMPTY();
    for (const k of Object.keys(base)) if (this.data[k] === undefined) this.data[k] = base[k];
    for (const k of Object.keys(base.settings)) if (this.data.settings[k] === undefined) this.data.settings[k] = base.settings[k];
    this.save();
  }

  save() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }

  list(kind) { return this.data[kind]; }
  get(kind, id) { return this.data[kind].find((x) => x.id === id) || null; }

  add(kind, item) {
    const row = { id: randomUUID(), createdAt: new Date().toISOString(), ...item };
    this.data[kind].push(row);
    this.save();
    return row;
  }

  update(kind, id, patch) {
    const row = this.get(kind, id);
    if (!row) throw new Error(`${kind} ${id} not found`);
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
    this.save();
    return row;
  }

  remove(kind, id) {
    const i = this.data[kind].findIndex((x) => x.id === id);
    if (i >= 0) { this.data[kind].splice(i, 1); this.save(); }
  }

  log(event, detail = {}) {
    this.data.log.push({ at: new Date().toISOString(), event, ...detail });
    if (this.data.log.length > 5000) this.data.log.splice(0, this.data.log.length - 5000);
    this.save();
  }

  get settings() { return this.data.settings; }
  setSettings(patch) {
    for (const [k, v] of Object.entries(patch)) {
      this.data.settings[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...this.data.settings[k], ...v } : v;
    }
    this.save();
    return this.data.settings;
  }
}
