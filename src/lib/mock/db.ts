/**
 * Tiny in-memory document store for the mock API, persisted to localStorage so
 * demo data survives reloads. Each module registers its own collections with
 * `db.collection(name, seed)`. Call `resetMockData()` (Settings → Reset demo data) to reseed.
 */
const STORAGE_KEY = 'hrms.mockdb.v1';

type Doc = { id: string; [k: string]: any };

class MockDb {
  private data: Record<string, Doc[]> = {};
  private seeds: Record<string, () => Doc[]> = {};
  private loaded = false;

  /** Collections first touched by a module that didn't own the seed — the seed is merged in when the owner registers it. */
  private unseeded = new Set<string>();

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.unseeded = new Set(parsed.__unseeded ?? []);
        delete parsed.__unseeded;
        this.data = parsed;
      }
    } catch {
      this.data = {};
    }
  }

  collection<T extends Doc = Doc>(name: string, seed?: () => T[]): T[] {
    this.load();
    if (seed && !this.seeds[name]) this.seeds[name] = seed as () => Doc[];
    if (!this.data[name]) {
      this.data[name] = this.seeds[name] ? this.seeds[name]!() : [];
      if (!this.seeds[name]) this.unseeded.add(name);
    } else if (this.seeds[name] && this.unseeded.has(name)) {
      // Another module wrote here before the owner's seed existed: keep those writes, add the seed.
      const existing = this.data[name]!;
      const ids = new Set(existing.map((d) => d.id));
      existing.push(...this.seeds[name]!().filter((d) => !ids.has(d.id)));
      this.unseeded.delete(name);
    }
    return this.data[name] as T[];
  }

  find<T extends Doc = Doc>(name: string, id: string): T | undefined {
    return this.collection<T>(name).find((d) => d.id === id);
  }

  insert<T extends Doc>(name: string, doc: T): T {
    this.collection(name).unshift(doc);
    return doc;
  }

  update<T extends Doc>(name: string, id: string, patch: Partial<T>): T | undefined {
    const doc = this.find<T>(name, id);
    if (!doc) return undefined;
    Object.assign(doc, patch);
    return doc;
  }

  remove(name: string, id: string) {
    const col = this.collection(name);
    const i = col.findIndex((d) => d.id === id);
    if (i >= 0) col.splice(i, 1);
  }

  persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.data, __unseeded: [...this.unseeded] }));
    } catch {
      /* storage full / blocked — demo continues in memory */
    }
  }

  reset() {
    this.data = {};
    this.unseeded.clear();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}

export const db = new MockDb();

export function resetMockData() {
  db.reset();
  window.location.reload();
}

export const nowIso = () => new Date().toISOString();

let seq = 1000;
export const newId = (prefix: string) => `${prefix}_${(Date.now() % 1e7).toString(36)}${(seq++).toString(36)}`;
