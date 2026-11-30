'use strict';
/* A just-big-enough fake DOM element for unit tests of code that builds a few elements (js/dialogs.js). It is not a
 * DOM: classes, attributes, children, simple selectors (.class, tag, :scope>.class) and click listeners only. */

class FakeElement {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.id = attrs.id || '';
    this.children = [];
    this.listeners = {};
    this._text = '';
    this.className = attrs.class || '';
    this.classList = {
      add: (...c) => { this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...c])].join(' '); },
      remove: (...c) => { this.className = this.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(' '); },
      contains: (c) => this.className.split(/\s+/).includes(c),
      toggle: (c, force) => { const on = force === undefined ? !this.classList.contains(c) : force; this.classList[on ? 'add' : 'remove'](c); return on; }
    };
  }

  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }

  set innerHTML(html) {
    this.children = [];
    for (const m of String(html).matchAll(/<(\w+)[^>]*?class="([^"]*)"[^>]*>/g)) this.children.push(new FakeElement(m[1], { class: m[2] }));
  }

  hasAttribute(n) { return n in this.attrs; }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v = '') { this.attrs[n] = String(v); if (n === 'open') this.open = true; }
  removeAttribute(n) { delete this.attrs[n]; if (n === 'open') this.open = false; }
  prepend(child) { this.children.unshift(child); }
  append(child) { this.children.push(child); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  click() { (this.listeners.click || []).forEach((fn) => fn({ target: this })); }

  querySelector(sel) {
    const direct = sel.startsWith(':scope>');
    const want = direct ? sel.slice(7) : sel;
    const test = (el) => (want.startsWith('.') ? el.classList.contains(want.slice(1)) : el.tagName === want.toUpperCase());
    const search = (el) => {
      for (const c of el.children) {
        if (test(c)) return c;
        if (!direct) { const deep = search(c); if (deep) return deep; }
      }
      return null;
    };
    return search(this);
  }
}

/** A <dialog>-like element: open/close state plus the showModal()/close() API. */
class FakeDialog extends FakeElement {
  constructor(id, attrs = {}) {
    super('dialog', { id, ...attrs });
    this.open = false;
    this.calls = [];
  }

  showModal() { this.calls.push('showModal'); this.open = true; this.attrs.open = ''; }
  close() { this.calls.push('close'); this.open = false; delete this.attrs.open; }
}

module.exports = { FakeElement, FakeDialog };
