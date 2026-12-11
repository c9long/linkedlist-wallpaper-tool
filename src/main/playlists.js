'use strict';
// Playlists: ordered or shuffled rotations of library items, advanced on a timer per display.

const crypto = require('crypto');
const { EventEmitter } = require('events');

function shuffle(arr, avoidFirst) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  if (a.length > 1 && a[0] === avoidFirst) [a[0], a[1]] = [a[1], a[0]];
  return a;
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

class Playlists extends EventEmitter {
  /**
   * @param store JsonStore with { playlists: [] }
   * @param settings JsonStore (uses .data.playlistState and .data.assignments)
   */
  constructor(store, settings, library) {
    super();
    this.store = store;
    this.settings = settings;
    this.library = library;
    this.timer = null;
  }

  get all() { return this.store.data.playlists; }
  get state() { return this.settings.data.playlistState; }

  list() { return this.all; }
  get(id) { return this.all.find((p) => p.id === id) || null; }

  changed() {
    this.store.save();
    this.emit('changed');
  }

  create({ name, items = [], interval = 30, order = 'sequence' } = {}) {
    const pl = {
      id: crypto.randomBytes(5).toString('hex'),
      name: (name || 'New playlist').slice(0, 120),
      items: items.filter((id) => this.library.get(id)),
      interval,
      order,
      createdAt: Date.now(),
    };
    this.all.push(pl);
    this.changed();
    return pl;
  }

  update(id, patch) {
    const pl = this.get(id);
    if (!pl) throw new Error('Playlist not found');
    if (typeof patch.name === 'string') pl.name = patch.name.slice(0, 120) || 'Playlist';
    if (Array.isArray(patch.items)) pl.items = patch.items.filter((x, i, a) => typeof x === 'string' && a.indexOf(x) === i);
    if (Number.isFinite(patch.interval)) pl.interval = Math.max(0, Math.min(24 * 60 * 7, patch.interval));
    if (patch.order === 'sequence' || patch.order === 'shuffle') pl.order = patch.order;
    // Reset rotation state of displays using this playlist so changes apply immediately.
    for (const st of Object.values(this.state)) if (st.playlistId === id) st.bag = null;
    this.settings.save();
    this.changed();
    return pl;
  }

  remove(id) {
    this.store.data.playlists = this.all.filter((p) => p.id !== id);
    for (const [k, st] of Object.entries(this.state)) if (st.playlistId === id) delete this.state[k];
    const a = this.settings.data.assignments;
    for (const [k, v] of Object.entries(a)) if (v && v.kind === 'playlist' && v.id === id) delete a[k];
    this.settings.save();
    this.changed();
  }

  /** Remove deleted library items from all playlists. */
  pruneItems(ids) {
    const set = new Set(ids);
    let changed = false;
    for (const pl of this.all) {
      const before = pl.items.length;
      pl.items = pl.items.filter((x) => !set.has(x));
      if (pl.items.length !== before) changed = true;
    }
    if (changed) this.changed();
  }

  addItems(id, itemIds) {
    const pl = this.get(id);
    if (!pl) throw new Error('Playlist not found');
    return this.update(id, { items: [...pl.items, ...itemIds.filter((x) => !pl.items.includes(x))] });
  }

  _validItems(pl) {
    return pl.items.filter((id) => this.library.get(id));
  }

  _ensureState(key, pl) {
    const items = this._validItems(pl);
    if (!items.length) return null;
    let st = this.state[key];
    const intervalMs = (pl.interval || 0) * 60000;
    if (!st || st.playlistId !== pl.id) {
      st = this.state[key] = { playlistId: pl.id, pos: 0, bag: null, nextAt: intervalMs ? Date.now() + intervalMs : 0 };
    }
    if (!st.bag || !sameSet(st.bag, items) || (pl.order === 'sequence' && st.bag.join() !== items.join())) {
      const current = st.bag ? st.bag[st.pos] : null;
      st.bag = pl.order === 'shuffle' ? shuffle(items) : items.slice();
      const at = current ? st.bag.indexOf(current) : -1;
      st.pos = at >= 0 ? at : Math.min(st.pos || 0, st.bag.length - 1);
      this.settings.save();
    }
    if (intervalMs && !st.nextAt) st.nextAt = Date.now() + intervalMs;
    if (!intervalMs) st.nextAt = 0;
    return st;
  }

  currentItemId(key, playlistId) {
    const pl = this.get(playlistId);
    if (!pl) return null;
    const st = this._ensureState(key, pl);
    return st ? st.bag[st.pos % st.bag.length] : null;
  }

  /** Advance the playlist shown on `key`. Returns true if it changed. */
  advance(key, dir = 1) {
    const a = this.settings.data.assignments[key] || (key !== 'span' ? this.settings.data.assignments['*'] : null);
    if (!a || a.kind !== 'playlist') return false;
    const pl = this.get(a.id);
    if (!pl) return false;
    const st = this._ensureState(key, pl);
    if (!st || st.bag.length < 2) return false;
    const prev = st.bag[st.pos];
    st.pos += dir;
    if (st.pos >= st.bag.length) {
      st.pos = 0;
      if (pl.order === 'shuffle') st.bag = shuffle(st.bag, prev);
    } else if (st.pos < 0) st.pos = st.bag.length - 1;
    st.nextAt = pl.interval ? Date.now() + pl.interval * 60000 : 0;
    this.settings.save();
    return true;
  }

  /** Start the rotation timer. `getKeys` returns the slot keys currently on screen. */
  start(getKeys, onAdvance) {
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      const now = Date.now();
      const due = [];
      for (const key of getKeys()) {
        const st = this.state[key];
        if (st && st.nextAt && now >= st.nextAt && this.advance(key)) due.push(key);
      }
      if (due.length) onAdvance(due);
    }, 10000);
  }
}

module.exports = { Playlists };
