'use strict';
/* Fault rules for the mock provider. A rule picks requests by tag and says how to misbehave:
 *   { target: 'get_vod_streams', kind: 'status', status: 503, times: 2 }   two 503s, then healthy again
 *   { target: 'stream', kind: 'hang' }                                     every media request never answers
 *   { target: '*', kind: 'latency', ms: 800 }                              everything is slow
 * Tags of a request: '*', 'api'|'stream'|'img'|'m3u', the action ('auth', 'get_vod_streams', ...), its group
 * ('vod'|'live'|'series'), the media type ('movie'|'series'|'live') and image kind ('vod', 'live', 'series',
 * 'backdrop', 'episode'). `target` may be one tag, a list of tags (any), or 're:<regex>' tested against the path. */

const { mulberry32 } = require('./catalog');

const KINDS = ['latency', 'status', 'hang', 'reset', 'truncate', 'malformed', 'empty', 'wrongType', 'drip', 'body'];
const TARGETS_HELP = "'*', api, stream, img, m3u, auth, get_vod_categories, get_vod_streams, get_live_categories, get_live_streams, get_series_categories, get_series, get_series_info, get_vod_info, movie, series, live, vod, backdrop, episode";

function createFaultEngine(seed = 1) {
  const rand = mulberry32((seed >>> 0) ^ 0xfa17);
  let rules = [];
  let nextId = 1;

  const normalize = (input) => {
    if (!input || typeof input !== 'object') throw new Error('A fault rule must be an object');
    const kind = input.kind || input.type;
    if (!KINDS.includes(kind)) throw new Error(`Unknown fault kind "${kind}" (use ${KINDS.join(', ')})`);
    const target = input.target == null ? '*' : input.target;
    return {
      id: input.id || `f${nextId++}`,
      target,
      kind,
      ms: input.ms,
      jitterMs: input.jitterMs,
      status: input.status,
      body: input.body,
      contentType: input.contentType,
      fraction: input.fraction,
      bytes: input.bytes,
      bytesPerSec: input.bytesPerSec,
      times: input.times,
      skip: input.skip,
      every: input.every,
      prob: input.prob,
      seen: 0,
      fired: 0
    };
  };

  const matches = (rule, tags, path) => {
    const list = Array.isArray(rule.target) ? rule.target : [rule.target];
    return list.some((t) => (typeof t === 'string' && t.startsWith('re:') ? new RegExp(t.slice(3)).test(path) : tags.has(t)));
  };

  return {
    KINDS,
    TARGETS_HELP,
    /** Accepts a rule, a list of rules, { rules: [...], replace?: bool } or { reset: true }. Returns the active rules. */
    configure(input) {
      if (input && input.reset) rules = [];
      let list = [];
      if (Array.isArray(input)) list = input;
      else if (input && Array.isArray(input.rules)) {
        if (input.replace) rules = [];
        list = input.rules;
      } else if (input && input.kind) list = [input];
      for (const r of list) rules.push(normalize(r));
      return this.list();
    },
    reset() {
      rules = [];
    },
    list() {
      return rules.map((r) => ({ ...r }));
    },
    /** The rules that fire for this request, in order; counters advance as a side effect. */
    resolve(tags, path) {
      const hit = [];
      for (const rule of rules) {
        if (!matches(rule, tags, path)) continue;
        rule.seen++;
        if (rule.skip && rule.seen <= rule.skip) continue;
        if (rule.every && (rule.seen - (rule.skip || 0)) % rule.every !== 0) continue;
        if (rule.prob != null && rand() >= rule.prob) continue;
        if (rule.times != null && rule.fired >= rule.times) continue;
        rule.fired++;
        hit.push(rule);
      }
      return hit;
    },
    jitter(rule) {
      return Math.round((rule.ms || 0) + (rule.jitterMs ? rand() * rule.jitterMs : 0));
    }
  };
}

module.exports = { createFaultEngine, KINDS };
