/* DOM + misc helpers shared by all views. Exposes window.U */
(function () {
  'use strict';

  function append(el, child) {
    if (child == null || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  /** h('div', { class, style, onClick, ... }, ...children) */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'style' && typeof v === 'object') {
          for (var s in v) {
            if (s.indexOf('--') === 0) el.style.setProperty(s, v[s]);
            else el.style[s] = v[s];
          }
        } else if (k === 'html') el.innerHTML = v; // trusted markup only (icons)
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'indeterminate') el[k] = v;
        else if (k === 'dataset') { for (var d in v) el.dataset[d] = v[d]; }
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function add(el) {
    for (var i = 1; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function debounce(fn, ms) {
    var t;
    return function () {
      var args = arguments;
      var self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  // ---------------------------------------------------------------- colors ("r g b" floats <-> #hex)

  function weToHex(str) {
    var p = String(str || '1 1 1').trim().split(/\s+/).map(Number);
    var hx = function (x) {
      var n = Math.round(Math.max(0, Math.min(1, isFinite(x) ? x : 0)) * 255);
      return (n < 16 ? '0' : '') + n.toString(16);
    };
    return '#' + hx(p[0]) + hx(p[1]) + hx(p[2]);
  }

  function hexToWe(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return '1 1 1';
    var f = function (x) { return +(parseInt(x, 16) / 255).toFixed(4); };
    return f(m[1]) + ' ' + f(m[2]) + ' ' + f(m[3]);
  }

  // ---------------------------------------------------------------- condition evaluator
  // Supports the expressions used by project.json "condition" fields, e.g.
  //   "showclock.value == true", "style.value == 1 || style.value == 'bars'", "!(a.value)"

  function tokenize(src) {
    var re = /\s*(?:(\d+\.?\d*|\.\d+)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)|(===|!==|==|!=|<=|>=|&&|\|\||[!<>()]))/y;
    var out = [];
    var pos = 0;
    while (pos < src.length) {
      if (/^\s*$/.test(src.slice(pos))) break;
      re.lastIndex = pos;
      var m = re.exec(src);
      if (!m) throw new Error('bad token');
      if (m[1] !== undefined) out.push({ t: 'v', v: parseFloat(m[1]) });
      else if (m[2] !== undefined) out.push({ t: 'v', v: m[2].slice(1, -1).replace(/\\(.)/g, '$1') });
      else if (m[3] !== undefined) out.push({ t: 'id', v: m[3] });
      else out.push({ t: 'op', v: m[4] });
      pos = re.lastIndex;
    }
    return out;
  }

  function evalCondition(src, values) {
    if (!src) return true;
    try {
      var toks = tokenize(String(src));
      var i = 0;
      var peek = function () { return toks[i]; };
      var take = function () { return toks[i++]; };
      var isOp = function (v) { var t = peek(); return t && t.t === 'op' && t.v === v; };
      var primary = function () {
        var t = take();
        if (!t) throw new Error('eof');
        if (t.t === 'v') return t.v;
        if (t.t === 'op' && t.v === '(') { var v = or(); if (!isOp(')')) throw new Error(')'); take(); return v; }
        if (t.t === 'id') {
          if (t.v === 'true') return true;
          if (t.v === 'false') return false;
          if (t.v === 'null' || t.v === 'undefined') return null;
          var key = t.v.replace(/\.value$/, '');
          return values && key in values ? values[key] : undefined;
        }
        throw new Error('unexpected');
      };
      var unary = function () {
        if (isOp('!')) { take(); return !unary(); }
        return primary();
      };
      var cmp = function () {
        var a = unary();
        var t = peek();
        if (t && t.t === 'op' && /^(===|!==|==|!=|<=|>=|<|>)$/.test(t.v)) {
          take();
          var b = unary();
          switch (t.v) {
            /* eslint-disable eqeqeq */
            case '===': case '==': return a == b || String(a) === String(b);
            case '!==': case '!=': return !(a == b || String(a) === String(b));
            case '<': return a < b;
            case '>': return a > b;
            case '<=': return a <= b;
            case '>=': return a >= b;
          }
        }
        return a;
      };
      var and = function () {
        var v = cmp();
        while (isOp('&&')) { take(); var r = cmp(); v = v && r; }
        return v;
      };
      var or = function () {
        var v = and();
        while (isOp('||')) { take(); var r = and(); v = v || r; }
        return v;
      };
      var result = or();
      return !!result;
    } catch (e) {
      return true; // unknown syntax: show the property
    }
  }

  // ---------------------------------------------------------------- overlays

  var layer = function () { return document.getElementById('layer'); };

  function toast(title, body, kind) {
    kind = kind || 'info';
    var icon = kind === 'error' ? 'alert' : kind === 'ok' ? 'check' : 'info';
    var el = h('div', { class: 'toast ' + kind },
      h('span', { html: window.I(icon, 18) }),
      h('div', null, h('div', { class: 't-title' }, title), body ? h('div', { class: 't-body' }, body) : null));
    document.getElementById('toasts').appendChild(el);
    var ms = kind === 'error' ? 7000 : 3500;
    setTimeout(function () {
      el.style.transition = 'opacity .2s, transform .2s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(function () { el.remove(); }, 220);
    }, ms);
  }

  /** modal({ title, body: Node, wide, buttons: [{ label, primary, danger, onClick → false keeps open }] }) */
  function modal(opts) {
    var backdrop;
    var close = function () {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (opts.onClose) opts.onClose();
    };
    var onKey = function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'Enter' && opts.enterSubmits !== false && e.target.tagName !== 'TEXTAREA') {
        var primary = (opts.buttons || []).find(function (b) { return b.primary; });
        if (primary) { e.preventDefault(); run(primary); }
      }
    };
    var run = function (b) {
      Promise.resolve(b.onClick ? b.onClick() : undefined).then(function (keep) { if (keep !== false) close(); });
    };
    var foot = h('div', { class: 'modal-foot' }, (opts.buttons || []).map(function (b) {
      return h('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '') + (b.ghost ? ' ghost' : ''), onClick: function () { run(b); } }, b.label);
    }));
    var box = h('div', { class: 'modal' + (opts.wide ? ' wide' : '') },
      opts.title ? h('div', { class: 'modal-head' }, opts.title) : null,
      h('div', { class: 'modal-body' }, opts.body),
      foot);
    backdrop = h('div', { class: 'backdrop', onMousedown: function (e) { if (e.target === backdrop) close(); } }, box);
    layer().appendChild(backdrop);
    document.addEventListener('keydown', onKey, true);
    var first = box.querySelector('input, textarea, select');
    if (first) setTimeout(function () { first.focus(); if (first.select) first.select(); }, 30);
    return { close: close, el: box };
  }

  function confirmDialog(title, text, okLabel, danger) {
    return new Promise(function (resolve) {
      var answered = false;
      modal({
        title: title,
        body: h('p', null, text),
        buttons: [
          { label: 'Cancel', ghost: true, onClick: function () { answered = true; resolve(false); } },
          { label: okLabel || 'OK', primary: !danger, danger: !!danger, onClick: function () { answered = true; resolve(true); } },
        ],
        onClose: function () { if (!answered) resolve(false); },
      });
    });
  }

  var openMenu = null;
  /** menu(anchorEl, [{ label, icon, onClick, danger, disabled } | 'sep' | { header }]) */
  function menu(anchor, items, opts) {
    if (openMenu) openMenu();
    var el = h('div', { class: 'menu' }, items.map(function (it) {
      if (it === 'sep') return h('div', { class: 'menu-sep' });
      if (it.header) return h('div', { class: 'menu-label' }, it.header);
      return h('button', {
        class: 'menu-item' + (it.danger ? ' danger' : ''),
        disabled: !!it.disabled,
        onClick: function () { close(); if (it.onClick) it.onClick(); },
      }, it.icon ? h('span', { html: window.I(it.icon, 16) }) : h('span', { style: { width: '16px' } }), it.label);
    }));
    layer().appendChild(el);
    var r = anchor.getBoundingClientRect();
    var mw = el.offsetWidth;
    var mh = el.offsetHeight;
    var left = (opts && opts.alignRight) ? r.right - mw : r.left;
    var top = r.bottom + 6;
    if (left + mw > innerWidth - 8) left = innerWidth - mw - 8;
    if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = top + 'px';
    var onDown = function (e) { if (!el.contains(e.target)) close(); };
    var onKey = function (e) { if (e.key === 'Escape') close(); };
    function close() {
      el.remove();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
      openMenu = null;
    }
    setTimeout(function () {
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', close);
    }, 0);
    openMenu = close;
    return close;
  }

  function toggle(checked, onChange) {
    var input = h('input', { type: 'checkbox', checked: !!checked, onChange: function () { onChange(input.checked); } });
    return h('label', { class: 'toggle' }, input, h('span', { class: 'track' }));
  }

  function select(options, value, onChange, attrs) {
    var el = h('select', Object.assign({ class: 'select', onChange: function () { onChange(el.value); } }, attrs || {}),
      options.map(function (o) {
        return h('option', { value: String(o.value), selected: String(o.value) === String(value) }, o.label);
      }));
    return el;
  }

  function segmented(options, value, onChange) {
    var el = h('div', { class: 'segmented' });
    options.forEach(function (o) {
      el.appendChild(h('button', {
        class: String(o.value) === String(value) ? 'active' : '',
        title: o.title || '',
        onClick: function () { onChange(o.value); },
      }, o.icon ? h('span', { html: window.I(o.icon, 14) }) : null, o.label));
    });
    return el;
  }

  function rangeFill(input) {
    var min = parseFloat(input.min) || 0;
    var max = parseFloat(input.max) || 100;
    var v = parseFloat(input.value);
    input.style.setProperty('--fill', ((v - min) / (max - min || 1)) * 100 + '%');
  }

  function fmtNumber(v, step) {
    var s = Number(step) || 1;
    var decimals = s >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(s) - 1e-9));
    return Number(v).toFixed(decimals);
  }

  function plural(n, word, pluralWord) {
    return n + ' ' + (n === 1 ? word : (pluralWord || word + 's'));
  }

  window.U = {
    h: h, add: add, clear: clear, debounce: debounce, weToHex: weToHex, hexToWe: hexToWe,
    evalCondition: evalCondition, toast: toast, modal: modal, confirm: confirmDialog, menu: menu, closeMenu: function () { if (openMenu) openMenu(); },
    toggle: toggle, select: select, segmented: segmented, rangeFill: rangeFill, fmtNumber: fmtNumber, plural: plural,
  };
})();
