/* Bounded Map with least-recently-used eviction. UMD: window.StreamlineCore.LRU / require(). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.StreamlineCore = root.StreamlineCore || {}).LRU = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * @param {number|{max?:number,maxCost?:number,cost?:(v:any,k:any)=>number,canEvict?:(k:any,v:any)=>boolean,onEvict?:(k:any,v:any)=>void}} options
   *   max      entry limit (default Infinity); a number argument means { max }.
   *   maxCost  total cost limit, where cost(value, key) defaults to 1 per entry.
   *   canEvict return false to pin an entry (it is skipped; the cache may stay over its limit until it can shrink).
   *   onEvict  called for capacity evictions only (not for delete/clear).
   * The entry that was just written is never evicted by its own write.
   */
  class LRU {
    constructor(options) {
      const o = typeof options === 'number' ? { max: options } : options || {};
      this.max = o.max == null ? Infinity : Math.max(1, Math.floor(o.max) || 1);
      this.maxCost = o.maxCost == null ? Infinity : Math.max(0, o.maxCost);
      this.costOf = typeof o.cost === 'function' ? o.cost : null;
      this.canEvict = typeof o.canEvict === 'function' ? o.canEvict : null;
      this.onEvict = typeof o.onEvict === 'function' ? o.onEvict : null;
      this.map = new Map();
      this.totalCost = 0;
    }

    get size() { return this.map.size; }
    has(key) { return this.map.has(key); }
    /** Value without touching the recency order. */
    peek(key) { const e = this.map.get(key); return e === undefined ? undefined : e.v; }
    /** Value, marking it as the most recently used. */
    get(key) {
      const e = this.map.get(key);
      if (e === undefined) return undefined;
      this.map.delete(key);
      this.map.set(key, e);
      return e.v;
    }
    set(key, value) {
      const c = this.costOf ? Math.max(0, Number(this.costOf(value, key)) || 0) : 1;
      const old = this.map.get(key);
      if (old !== undefined) { this.totalCost -= old.c; this.map.delete(key); }
      this.map.set(key, { v: value, c });
      this.totalCost += c;
      this._trim(key);
      return this;
    }
    /** Marks key as most recently used and re-checks the bounds (for pinned entries that became evictable). */
    touch(key) { const e = this.map.get(key); if (e !== undefined) { this.map.delete(key); this.map.set(key, e); this._trim(key); } return e !== undefined; }
    delete(key) {
      const e = this.map.get(key);
      if (e === undefined) return false;
      this.totalCost -= e.c;
      return this.map.delete(key);
    }
    clear() { this.map.clear(); this.totalCost = 0; }
    /**
     * Evicts the least recently used entries (pinned ones are skipped, so more than n may remain) until at most n are left;
     * onEvict runs for each, like a capacity eviction. Returns how many entries went.
     */
    trimTo(n) {
      const keep = Math.max(0, Math.floor(n) || 0);
      let dropped = 0;
      for (const [k, e] of this.map) {
        if (this.map.size <= keep) break;
        if (this.canEvict && !this.canEvict(k, e.v)) continue;
        this.map.delete(k);
        this.totalCost -= e.c;
        dropped++;
        if (this.onEvict) { try { this.onEvict(k, e.v); } catch { /* a failing hook must not stop the trim */ } }
      }
      return dropped;
    }
    /** Keys from the least to the most recently used. */
    keys() { return this.map.keys(); }
    *values() { for (const e of this.map.values()) yield e.v; }
    *entries() { for (const [k, e] of this.map) yield [k, e.v]; }

    _over() { return this.map.size > this.max || this.totalCost > this.maxCost; }
    _trim(keep) {
      if (!this._over()) return;
      for (const [k, e] of this.map) {
        if (!this._over()) break;
        if (k === keep || (this.canEvict && !this.canEvict(k, e.v))) continue;
        this.map.delete(k);
        this.totalCost -= e.c;
        if (this.onEvict) { try { this.onEvict(k, e.v); } catch { /* a failing hook must not stop the trim */ } }
      }
    }
  }

  return LRU;
});
