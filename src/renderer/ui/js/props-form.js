/* Renders an item's customizable properties and sends changes live. window.PropsForm(item) → Node */
(function () {
  'use strict';
  var h = window.U.h;
  var U = window.U;

  window.PropsForm = function (item, opts) {
    opts = opts || {};
    var schema = window.App.schemaFor(item);
    var values = window.App.valuesFor(item);
    var keys = Object.keys(schema).sort(function (a, b) { return (schema[a].order || 0) - (schema[b].order || 0); });
    var root = h('div', { class: 'props' });
    if (!keys.length) {
      root.appendChild(h('div', { class: 'prop-text' }, 'This wallpaper has no customizable properties.'));
      return root;
    }

    var pending = {};
    var flush = U.debounce(function () {
      var send = pending;
      pending = {};
      window.App.call('library:setValues', item.id, send);
    }, 90);

    var rows = [];
    function set(key, value) {
      values[key] = value;
      pending[key] = value;
      flush();
      updateVisibility();
    }

    function updateVisibility() {
      rows.forEach(function (r) {
        r.el.classList.toggle('hidden', !U.evalCondition(r.def.condition, values));
      });
    }

    function control(key, def) {
      var v = values[key];
      switch (def.type) {
        case 'slider': {
          var out = h('span', { class: 'prop-value' }, U.fmtNumber(v, def.step));
          var input = h('input', { type: 'range', min: def.min, max: def.max, step: def.step || 1, value: v });
          U.rangeFill(input);
          input.addEventListener('input', function () {
            var n = parseFloat(input.value);
            out.textContent = U.fmtNumber(n, def.step);
            U.rangeFill(input);
            set(key, n);
          });
          input.addEventListener('dblclick', function () {
            input.value = def.value;
            input.dispatchEvent(new Event('input'));
          });
          return { label: h('div', { class: 'prop-label' }, h('span', null, def.text), out), el: h('div', { class: 'row' }, input) };
        }
        case 'bool':
          return { inline: true, el: U.toggle(v, function (c) { set(key, c); }) };
        case 'combo':
          return { el: U.select(def.options || [], v, function (val) {
            var opt = (def.options || []).find(function (o) { return String(o.value) === val; });
            set(key, opt ? opt.value : val);
          }) };
        case 'color': {
          var c = h('input', { type: 'color', value: U.weToHex(v) });
          c.addEventListener('input', function () { set(key, U.hexToWe(c.value)); });
          return { inline: true, el: c };
        }
        case 'textinput': {
          var t = h('input', { class: 'input', value: v == null ? '' : String(v) });
          var send = U.debounce(function () { set(key, t.value); }, 350);
          t.addEventListener('input', send);
          return { el: t };
        }
        case 'file':
        case 'directory': {
          var p = h('input', { class: 'input', value: v || '', placeholder: def.type === 'file' ? 'No file chosen' : 'No folder chosen', readonly: true });
          var btn = h('button', { class: 'btn sm', onClick: function () {
            window.App.call('dialog:pickPath', { kind: def.type }).then(function (path) {
              if (path) { p.value = path; set(key, path); }
            });
          } }, 'Browse');
          return { el: h('div', { class: 'row' }, p, btn) };
        }
        case 'text':
          return { text: true, el: h('div', { class: 'prop-text' }, def.text) };
        default:
          return null;
      }
    }

    var head = h('div', { class: 'props-head' },
      h('div', { class: 'group-title' }, 'Customize'),
      h('button', { class: 'btn ghost sm', title: 'Reset every property to its default value', onClick: function () {
        window.App.call('library:resetValues', item.id).then(function () { if (opts.onReset) opts.onReset(); });
      } }, h('span', { html: window.I('refresh', 14) }), 'Reset'));
    root.appendChild(head);

    var currentGroup = null;
    keys.forEach(function (key, idx) {
      var def = schema[key];
      var c = control(key, def);
      if (!c) return;
      var group = def.group || '';
      if (group !== currentGroup && (group || idx > 0)) {
        if (group) root.appendChild(h('div', { class: 'group-title' }, group));
        currentGroup = group;
      }
      var row;
      if (c.text) row = h('div', { class: 'prop' }, c.el);
      else if (c.inline) row = h('div', { class: 'prop inline' }, h('div', { class: 'prop-label' }, def.text), c.el);
      else row = h('div', { class: 'prop' }, c.label || h('div', { class: 'prop-label' }, def.text), c.el);
      rows.push({ el: row, def: def });
      root.appendChild(row);
    });
    updateVisibility();
    return root;
  };
})();
