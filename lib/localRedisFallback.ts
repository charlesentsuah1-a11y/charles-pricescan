import fs from 'fs';
import path from 'path';

interface SerializedLocalStore {
  kv: Record<string, unknown>;
  expires: Record<string, number>;
  hashes: Record<string, Record<string, unknown>>;
  sets: Record<string, string[]>;
  lists: Record<string, unknown[]>;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'local-redis.json');

export class FileBackedRedis {
  private storePath: string;
  private kv = new Map<string, unknown>();
  private expires = new Map<string, number>();
  private hashes = new Map<string, Map<string, unknown>>();
  private sets = new Map<string, Set<string>>();
  private lists = new Map<string, unknown[]>();
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(storePath = DEFAULT_STORE_PATH) {
    this.storePath = storePath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<SerializedLocalStore>;
      if (parsed.kv) {
        for (const [k, v] of Object.entries(parsed.kv)) this.kv.set(k, v);
      }
      if (parsed.expires) {
        for (const [k, v] of Object.entries(parsed.expires)) {
          if (typeof v === 'number' && v > Date.now()) this.expires.set(k, v);
        }
      }
      if (parsed.hashes) {
        for (const [hk, hv] of Object.entries(parsed.hashes)) {
          const map = new Map<string, unknown>();
          for (const [fk, fv] of Object.entries(hv)) map.set(fk, fv);
          this.hashes.set(hk, map);
        }
      }
      if (parsed.sets) {
        for (const [sk, sv] of Object.entries(parsed.sets)) {
          this.sets.set(sk, new Set(Array.isArray(sv) ? sv : []));
        }
      }
      if (parsed.lists) {
        for (const [lk, lv] of Object.entries(parsed.lists)) {
          this.lists.set(lk, Array.isArray(lv) ? lv : []);
        }
      }
    } catch {
      // Start fresh if store is unreadable
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushSync();
    }, 50);
  }

  public flushSync(): boolean {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      const now = Date.now();
      for (const [k, exp] of Array.from(this.expires.entries())) {
        if (now >= exp) {
          this.expires.delete(k);
          this.kv.delete(k);
          this.hashes.delete(k);
          this.sets.delete(k);
          this.lists.delete(k);
        }
      }
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, {recursive: true});
      }
      const out: SerializedLocalStore = {
        kv: Object.fromEntries(this.kv.entries()),
        expires: Object.fromEntries(this.expires.entries()),
        hashes: Object.fromEntries(
          Array.from(this.hashes.entries()).map(([k, m]) => [k, Object.fromEntries(m.entries())]),
        ),
        sets: Object.fromEntries(
          Array.from(this.sets.entries()).map(([k, s]) => [k, Array.from(s)]),
        ),
        lists: Object.fromEntries(this.lists.entries()),
      };
      const tmp = `${this.storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(out), 'utf8');
      fs.renameSync(tmp, this.storePath);
      return true;
    } catch (err) {
      console.error(`[FileBackedRedis] Failed to persist store to ${this.storePath}:`, err);
      return false;
    }
  }

  public flushSyncOrThrow(): void {
    const ok = this.flushSync();
    if (!ok) {
      throw new Error(
        `Failed to persist database changes to disk (${this.storePath}). Check filesystem permissions or configure a persistent database.`,
      );
    }
  }

  private pruneIfExpired(key: string): void {
    const exp = this.expires.get(key);
    if (exp !== undefined && Date.now() >= exp) {
      this.expires.delete(key);
      this.kv.delete(key);
      this.hashes.delete(key);
      this.sets.delete(key);
      this.lists.delete(key);
    }
  }

  async get<T = string>(key: string): Promise<T | null> {
    this.pruneIfExpired(key);
    const val = this.kv.get(key);
    return val === undefined ? null : (val as T);
  }

  async set(key: string, value: unknown, opts?: {ex?: number}): Promise<string> {
    this.kv.set(key, value);
    if (opts?.ex && opts.ex > 0) {
      this.expires.set(key, Date.now() + opts.ex * 1000);
    } else {
      this.expires.delete(key);
    }
    this.scheduleFlush();
    return 'OK';
  }

  async del(...keys: string[]): Promise<number> {
    let removed = 0;
    for (const k of keys) {
      if (this.kv.delete(k)) removed += 1;
      if (this.hashes.delete(k)) removed += 1;
      if (this.sets.delete(k)) removed += 1;
      if (this.lists.delete(k)) removed += 1;
      this.expires.delete(k);
    }
    if (removed > 0) this.scheduleFlush();
    return removed;
  }

  async exists(...keys: string[]): Promise<number> {
    let count = 0;
    for (const k of keys) {
      this.pruneIfExpired(k);
      if (this.kv.has(k) || this.hashes.has(k) || this.sets.has(k) || this.lists.has(k)) {
        count += 1;
      }
    }
    return count;
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (
      !this.kv.has(key) &&
      !this.hashes.has(key) &&
      !this.sets.has(key) &&
      !this.lists.has(key)
    ) {
      return 0;
    }
    this.expires.set(key, Date.now() + seconds * 1000);
    this.scheduleFlush();
    return 1;
  }

  async incr(key: string): Promise<number> {
    this.pruneIfExpired(key);
    const cur = Number(this.kv.get(key) ?? 0);
    const next = (Number.isFinite(cur) ? cur : 0) + 1;
    this.kv.set(key, next);
    this.scheduleFlush();
    return next;
  }

  async hget<T = unknown>(key: string, field: string): Promise<T | null> {
    this.pruneIfExpired(key);
    const h = this.hashes.get(key);
    if (!h || !h.has(field)) return null;
    return h.get(field) as T;
  }

  async hset(key: string, values: Record<string, unknown>): Promise<number> {
    this.pruneIfExpired(key);
    let h = this.hashes.get(key);
    if (!h) {
      h = new Map<string, unknown>();
      this.hashes.set(key, h);
    }
    let added = 0;
    for (const [fk, fv] of Object.entries(values)) {
      if (fv === undefined) continue;
      if (!h.has(fk)) added += 1;
      h.set(fk, fv);
    }
    this.scheduleFlush();
    return added;
  }

  async hdel(key: string, ...fields: string[]): Promise<number> {
    const h = this.hashes.get(key);
    if (!h) return 0;
    let removed = 0;
    for (const f of fields) {
      if (h.delete(f)) removed += 1;
    }
    if (removed > 0) this.scheduleFlush();
    return removed;
  }

  async hgetall<T extends Record<string, unknown> = Record<string, unknown>>(
    key: string,
  ): Promise<T | null> {
    this.pruneIfExpired(key);
    const h = this.hashes.get(key);
    if (!h || h.size === 0) return null;
    return Object.fromEntries(h.entries()) as T;
  }

  async hlen(key: string): Promise<number> {
    this.pruneIfExpired(key);
    return this.hashes.get(key)?.size ?? 0;
  }

  async hexists(key: string, field: string): Promise<number> {
    this.pruneIfExpired(key);
    return this.hashes.get(key)?.has(field) ? 1 : 0;
  }

  async hincrby(key: string, field: string, increment: number): Promise<number> {
    this.pruneIfExpired(key);
    let h = this.hashes.get(key);
    if (!h) {
      h = new Map<string, unknown>();
      this.hashes.set(key, h);
    }
    const cur = Number(h.get(field) ?? 0);
    const next = (Number.isFinite(cur) ? cur : 0) + increment;
    h.set(field, next);
    this.scheduleFlush();
    return next;
  }

  async sadd(key: string, ...members: string[]): Promise<number> {
    this.pruneIfExpired(key);
    let s = this.sets.get(key);
    if (!s) {
      s = new Set<string>();
      this.sets.set(key, s);
    }
    let added = 0;
    for (const m of members) {
      const str = String(m);
      if (!s.has(str)) {
        s.add(str);
        added += 1;
      }
    }
    if (added > 0) this.scheduleFlush();
    return added;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    const s = this.sets.get(key);
    if (!s) return 0;
    let removed = 0;
    for (const m of members) {
      if (s.delete(String(m))) removed += 1;
    }
    if (removed > 0) this.scheduleFlush();
    return removed;
  }

  async smembers(key: string): Promise<string[]> {
    this.pruneIfExpired(key);
    return Array.from(this.sets.get(key) ?? []);
  }

  async scard(key: string): Promise<number> {
    this.pruneIfExpired(key);
    return this.sets.get(key)?.size ?? 0;
  }

  async lpush(key: string, ...elements: unknown[]): Promise<number> {
    this.pruneIfExpired(key);
    let list = this.lists.get(key);
    if (!list) {
      list = [];
      this.lists.set(key, list);
    }
    for (const el of elements) {
      list.unshift(el);
    }
    this.scheduleFlush();
    return list.length;
  }

  async rpush(key: string, ...elements: unknown[]): Promise<number> {
    this.pruneIfExpired(key);
    let list = this.lists.get(key);
    if (!list) {
      list = [];
      this.lists.set(key, list);
    }
    list.push(...elements);
    this.scheduleFlush();
    return list.length;
  }

  async lpop<T = unknown>(key: string): Promise<T | null> {
    this.pruneIfExpired(key);
    const list = this.lists.get(key);
    if (!list || list.length === 0) return null;
    const item = list.shift() as T;
    this.scheduleFlush();
    return item;
  }

  async lrange<T = unknown>(key: string, start: number, stop: number): Promise<T[]> {
    this.pruneIfExpired(key);
    const list = this.lists.get(key) ?? [];
    const len = list.length;
    if (len === 0) return [];
    const s = start < 0 ? Math.max(0, len + start) : start;
    const e = stop < 0 ? len + stop : Math.min(len - 1, stop);
    if (s > e || s >= len) return [];
    return list.slice(s, e + 1) as T[];
  }

  async lrem(key: string, _count: number, element: unknown): Promise<number> {
    const list = this.lists.get(key);
    if (!list) return 0;
    const target = String(element);
    const next = list.filter((item) => String(item) !== target);
    const removed = list.length - next.length;
    if (removed > 0) {
      this.lists.set(key, next);
      this.scheduleFlush();
    }
    return removed;
  }

  async ltrim(key: string, start: number, stop: number): Promise<string> {
    this.pruneIfExpired(key);
    const list = this.lists.get(key);
    if (!list || list.length === 0) return 'OK';
    const len = list.length;
    const s = start < 0 ? Math.max(0, len + start) : start;
    const e = stop < 0 ? len + stop : Math.min(len - 1, stop);
    if (s > e || s >= len) {
      this.lists.set(key, []);
    } else {
      this.lists.set(key, list.slice(s, e + 1));
    }
    this.scheduleFlush();
    return 'OK';
  }

  pipeline() {
    const ops: Array<() => Promise<unknown>> = [];
    const self = this;
    const chain = {
      get: (k: string) => {
        ops.push(() => self.get(k));
        return chain;
      },
      set: (k: string, v: unknown, o?: {ex?: number}) => {
        ops.push(() => self.set(k, v, o));
        return chain;
      },
      del: (...k: string[]) => {
        ops.push(() => self.del(...k));
        return chain;
      },
      exists: (...k: string[]) => {
        ops.push(() => self.exists(...k));
        return chain;
      },
      expire: (k: string, seconds: number) => {
        ops.push(() => self.expire(k, seconds));
        return chain;
      },
      incr: (k: string) => {
        ops.push(() => self.incr(k));
        return chain;
      },
      hget: (k: string, f: string) => {
        ops.push(() => self.hget(k, f));
        return chain;
      },
      hset: (k: string, v: Record<string, unknown>) => {
        ops.push(() => self.hset(k, v));
        return chain;
      },
      hdel: (k: string, ...f: string[]) => {
        ops.push(() => self.hdel(k, ...f));
        return chain;
      },
      hgetall: (k: string) => {
        ops.push(() => self.hgetall(k));
        return chain;
      },
      hlen: (k: string) => {
        ops.push(() => self.hlen(k));
        return chain;
      },
      hexists: (k: string, f: string) => {
        ops.push(() => self.hexists(k, f));
        return chain;
      },
      hincrby: (k: string, f: string, inc: number) => {
        ops.push(() => self.hincrby(k, f, inc));
        return chain;
      },
      sadd: (k: string, ...m: string[]) => {
        ops.push(() => self.sadd(k, ...m));
        return chain;
      },
      srem: (k: string, ...m: string[]) => {
        ops.push(() => self.srem(k, ...m));
        return chain;
      },
      smembers: (k: string) => {
        ops.push(() => self.smembers(k));
        return chain;
      },
      scard: (k: string) => {
        ops.push(() => self.scard(k));
        return chain;
      },
      lpush: (k: string, ...e: unknown[]) => {
        ops.push(() => self.lpush(k, ...e));
        return chain;
      },
      rpush: (k: string, ...e: unknown[]) => {
        ops.push(() => self.rpush(k, ...e));
        return chain;
      },
      lpop: (k: string) => {
        ops.push(() => self.lpop(k));
        return chain;
      },
      lrange: (k: string, start: number, stop: number) => {
        ops.push(() => self.lrange(k, start, stop));
        return chain;
      },
      lrem: (k: string, c: number, e: unknown) => {
        ops.push(() => self.lrem(k, c, e));
        return chain;
      },
      ltrim: (k: string, start: number, stop: number) => {
        ops.push(() => self.ltrim(k, start, stop));
        return chain;
      },
      exec: async <T extends unknown[] = unknown[]>(): Promise<T> => {
        const results: unknown[] = [];
        for (const op of ops) {
          results.push(await op());
        }
        return results as T;
      },
    };
    return chain;
  }
}
