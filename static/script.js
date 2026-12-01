/* NFA to DFA Converter, front end.
   Communicates with the Python Flask backend (/convert, /test-string) with
   full client-side subset construction, SVG diagrams, string simulator, and JFLAP (.jff) export. */
(() => {
  'use strict';

  const EPS = 'ε';
  const $ = (sel, root = document) => root.querySelector(sel);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uniq = (arr) => [...new Set(arr)];
  const splitList = (s) => s.split(/[\s,;]+/).filter(Boolean);

  /* ---------------- Presets ---------------- */
  const PRESETS = {
    ends01: {
      states: 'q0, q1, q2', alphabet: '0, 1', start: 'q0', finals: 'q2',
      trans: [['q0', '0', 'q0, q1'], ['q0', '1', 'q0'], ['q1', '1', 'q2']],
      sample: '1101',
    },
    enfa: {
      states: 'q0, q1, q2', alphabet: 'a, b', start: 'q0', finals: 'q2',
      trans: [['q0', 'a', 'q0'], ['q0', EPS, 'q1'], ['q1', 'b', 'q1'], ['q1', EPS, 'q2'], ['q2', 'a', 'q2']],
      sample: 'aabba',
    },
    containsab: {
      states: 'q0, q1, q2', alphabet: 'a, b', start: 'q0', finals: 'q2',
      trans: [['q0', 'a', 'q0, q1'], ['q0', 'b', 'q0'], ['q1', 'b', 'q2'], ['q2', 'a', 'q2'], ['q2', 'b', 'q2']],
      sample: 'bbaab',
    },
    third: {
      states: 'q0, q1, q2, q3', alphabet: '0, 1', start: 'q0', finals: 'q3',
      trans: [['q0', '0', 'q0'], ['q0', '1', 'q0, q1'], ['q1', '0', 'q2'], ['q1', '1', 'q2'], ['q2', '0', 'q3'], ['q2', '1', 'q3']],
      sample: '0100',
    },
  };

  /* ---------------- Transition rows ---------------- */
  const rowsHost = $('#trans-rows');

  function addRow(from = '', sym = '', to = '') {
    const row = document.createElement('div');
    row.className = 'trans-row';
    row.innerHTML = `
      <input type="text" class="t-from" aria-label="From state" placeholder="q0" value="${esc(from)}" autocomplete="off" spellcheck="false">
      <input type="text" class="t-sym" aria-label="Input symbol, or ε" placeholder="0 or ε" value="${esc(sym)}" autocomplete="off" spellcheck="false">
      <span class="arrow" aria-hidden="true">→</span>
      <input type="text" class="t-to row-to" aria-label="To states" placeholder="q1, q2" value="${esc(to)}" autocomplete="off" spellcheck="false">
      <div class="row-actions"><button type="button" class="icon-btn" aria-label="Remove this transition">×</button></div>`;
    row.querySelector('.icon-btn').addEventListener('click', () => {
      row.remove();
      if (!rowsHost.children.length) addRow();
    });
    rowsHost.appendChild(row);
    return row;
  }

  function loadPreset(key) {
    const p = PRESETS[key];
    if (!p) return;
    $('#states').value = p.states;
    $('#alphabet').value = p.alphabet;
    $('#start').value = p.start;
    $('#finals').value = p.finals;
    rowsHost.innerHTML = '';
    p.trans.forEach(([f, s, t]) => addRow(f, s, t));
    document.querySelectorAll('.preset').forEach((b) => b.classList.toggle('is-active', b.dataset.preset === key));
    $('#sim-input').placeholder = `For example ${p.sample}`;
    clearErrors();
    $('#builder').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  /* ---------------- Reading and validating input ---------------- */
  const errBox = $('#errors');
  function showErrors(list) {
    errBox.innerHTML = `<strong>Fix these before converting:</strong><ul>${list.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
    errBox.hidden = false;
  }
  function clearErrors() {
    errBox.hidden = true;
    errBox.innerHTML = '';
    document.querySelectorAll('.is-bad').forEach((el) => el.classList.remove('is-bad'));
  }

  function normSymbol(raw, alphabet) {
    const s = raw.trim();
    if (s === '' || s === EPS || s === 'λ' || /^(eps|epsilon)$/i.test(s)) return EPS;
    if (s === 'e' && !alphabet.includes('e')) return EPS;
    return s;
  }

  function readInput() {
    const errors = [];
    const states = uniq(splitList($('#states').value));
    const alphabet = uniq(splitList($('#alphabet').value));
    const start = $('#start').value.trim();
    const finals = uniq(splitList($('#finals').value));

    if (!states.length) errors.push('Add at least one state to Q.');
    if (!alphabet.length) errors.push('Add at least one symbol to Σ.');
    if (alphabet.includes(EPS)) errors.push('Leave ε out of Σ. It is added to the transitions automatically.');
    if (!start) errors.push('Enter a start state.');
    else if (!states.includes(start)) errors.push(`The start state “${start}” is not in Q.`);
    finals.forEach((f) => { if (!states.includes(f)) errors.push(`The accepting state “${f}” is not in Q.`); });

    const trans = new Map();
    const apiTrans = {};
    const apiEps = {};
    let transCount = 0;

    [...rowsHost.children].forEach((row, i) => {
      const from = row.querySelector('.t-from').value.trim();
      const symRaw = row.querySelector('.t-sym').value;
      const targets = splitList(row.querySelector('.t-to').value);
      if (!from && !symRaw.trim() && !targets.length) return; // blank row
      const n = i + 1;
      if (!from) { errors.push(`Transition ${n}: enter a from-state.`); return; }
      if (!states.includes(from)) errors.push(`Transition ${n}: “${from}” is not in Q.`);
      const sym = normSymbol(symRaw, alphabet);
      if (sym !== EPS && !alphabet.includes(sym)) errors.push(`Transition ${n}: “${sym}” is not in Σ. Add it to the alphabet or use ε.`);
      if (!targets.length) { errors.push(`Transition ${n}: enter at least one target state.`); return; }
      targets.forEach((t) => { if (!states.includes(t)) errors.push(`Transition ${n}: “${t}” is not in Q.`); });
      const key = from + '\u0000' + sym;
      if (!trans.has(key)) trans.set(key, new Set());
      targets.forEach((t) => {
        if (!trans.get(key).has(t)) {
          trans.get(key).add(t);
          transCount++;
        }
        if (sym === EPS) {
          if (!apiEps[from]) apiEps[from] = [];
          if (!apiEps[from].includes(t)) apiEps[from].push(t);
        } else {
          if (!apiTrans[from]) apiTrans[from] = {};
          if (!apiTrans[from][sym]) apiTrans[from][sym] = [];
          if (!apiTrans[from][sym].includes(t)) apiTrans[from][sym].push(t);
        }
      });
    });

    if (errors.length) return { errors };
    return {
      nfa: {
        states,
        alphabet,
        start,
        finals: new Set(finals),
        trans,
        transCount,
        apiPayload: {
          states,
          alphabet,
          start_state: start,
          final_states: finals,
          transitions: apiTrans,
          epsilon_transitions: apiEps,
        },
      },
    };
  }

  /* ---------------- Algorithm ---------------- */
  const stateKey = (set) => (set.length ? '{' + set.join(',') + '}' : '∅');

  function convertLocal(nfa) {
    const order = new Map(nfa.states.map((s, i) => [s, i]));
    const sortSet = (arr) => [...arr].sort((a, b) => order.get(a) - order.get(b));
    const get = (s, a) => nfa.trans.get(s + '\u0000' + a) || new Set();

    const closure = (seed) => {
      const seen = new Set(seed);
      const stack = [...seed];
      while (stack.length) {
        const u = stack.pop();
        for (const v of get(u, EPS)) if (!seen.has(v)) { seen.add(v); stack.push(v); }
      }
      return sortSet(seen);
    };
    const move = (set, a) => {
      const out = new Set();
      set.forEach((s) => get(s, a).forEach((t) => out.add(t)));
      return sortSet(out);
    };

    const closures = nfa.states.map((q) => ({ q, set: closure([q]) }));
    const startSet = closure([nfa.start]);
    const dstates = new Map(); // key -> {key,set,final,start}
    const dtrans = new Map();  // key -> {symbol: key}
    const steps = [];
    const queue = [startSet];
    const add = (set, isStart = false) => {
      const key = stateKey(set);
      dstates.set(key, { key, set, final: set.some((s) => nfa.finals.has(s)), start: isStart, dead: set.length === 0 });
    };
    add(startSet, true);

    while (queue.length) {
      const T = queue.shift();
      const tKey = stateKey(T);
      dtrans.set(tKey, {});
      for (const a of nfa.alphabet) {
        const mv = move(T, a);
        const cl = closure(mv);
        const k = stateKey(cl);
        const isNew = !dstates.has(k);
        if (isNew) { add(cl); queue.push(cl); }
        dtrans.get(tKey)[a] = k;
        steps.push({ T: tKey, a, mv: stateKey(mv), cl: k, isNew });
      }
    }
    const dstatesList = [...dstates.values()];
    return {
      closures,
      dstates: dstatesList,
      dtrans,
      steps,
      minimized: minimizeLocal(dstatesList, dtrans, nfa.alphabet, stateKey(startSet)),
    };
  }

  function minimizeLocal(dstates, dtrans, alphabet, startKey) {
    const finalSet = new Set(dstates.filter((d) => d.final).map((d) => d.key));
    const states = dstates.map((d) => d.key);
    let partitions = [];
    const acc = states.filter((s) => finalSet.has(s));
    const nonAcc = states.filter((s) => !finalSet.has(s));
    if (acc.length) partitions.push(acc);
    if (nonAcc.length) partitions.push(nonAcc);

    const fmt = (parts) => parts.map((p) => `{${p.join(', ')}}`);
    const partition_steps = [{
      iteration: 0,
      label: 'P₀ (Initial split: Accepting vs Non-accepting)',
      groups: fmt(partitions),
    }];

    let iter = 0;
    while (true) {
      iter++;
      const s2g = new Map();
      partitions.forEach((g, idx) => g.forEach((s) => s2g.set(s, idx)));
      const next = [];
      partitions.forEach((g) => {
        const buckets = new Map();
        g.forEach((s) => {
          const sig = alphabet.map((a) => s2g.get(dtrans.get(s)[a])).join('|');
          if (!buckets.has(sig)) buckets.set(sig, []);
          buckets.get(sig).push(s);
        });
        buckets.forEach((b) => next.push(b));
      });
      if (JSON.stringify(next) === JSON.stringify(partitions)) break;
      partitions = next;
      partition_steps.push({
        iteration: iter,
        label: `P${iter} (Refined equivalence classes)`,
        groups: fmt(partitions),
      });
    }

    const s2m = new Map();
    const groupNames = partitions.map((g) => (g.length === 1 ? g[0] : `[${g.join(', ')}]`));
    partitions.forEach((g, idx) => g.forEach((s) => s2m.set(s, groupNames[idx])));

    const minStart = s2m.get(startKey);
    const minFinals = [];
    const minTrans = {};
    const minDstates = partitions.map((g, idx) => {
      const rep = g[0];
      const name = groupNames[idx];
      const isFinal = finalSet.has(rep);
      if (isFinal) minFinals.push(name);
      minTrans[name] = {};
      alphabet.forEach((a) => { minTrans[name][a] = s2m.get(dtrans.get(rep)[a]); });
      return {
        key: name,
        merged_from: g,
        final: isFinal,
        start: name === minStart,
        dead: g.length === 1 && rep === '∅',
      };
    });

    return {
      states: groupNames,
      alphabet,
      start_state: minStart,
      final_states: minFinals,
      transitions: minTrans,
      dstates: minDstates,
      partition_steps,
      original_count: states.length,
      minimized_count: groupNames.length,
      already_minimal: states.length === groupNames.length,
    };
  }

  async function convertViaBackend(nfa) {
    try {
      const resp = await fetch('/convert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nfa.apiPayload),
      });
      if (!resp.ok) throw new Error('Flask endpoint returned error');
      const data = await resp.json();
      if (!data.success || !data.result) throw new Error(data.error || 'Conversion error');
      const res = data.result;
      const dtrans = new Map();
      Object.entries(res.transitions || {}).forEach(([k, v]) => dtrans.set(k, v));
      return {
        closures: res.closures,
        dstates: res.dstates,
        dtrans,
        steps: res.detailed_steps,
        minimized: res.minimized_dfa,
      };
    } catch (_) {
      return convertLocal(nfa);
    }
  }

  /* ---------------- Graph drawing (SVG) ---------------- */
  let uid = 0;
  function drawGraph(host, nodes, edges, startId) {
    const id = ++uid;
    nodes.forEach((n) => { n.r = Math.max(24, Math.round(n.label.length * 3.7 + 12)); });
    const maxR = Math.max(...nodes.map((n) => n.r));

    // Layer nodes by distance from the start state.
    const adj = new Map(nodes.map((n) => [n.id, []]));
    edges.forEach((e) => adj.get(e.from) && adj.get(e.from).push(e.to));
    const depth = new Map([[startId, 0]]);
    const queue = [startId];
    while (queue.length) {
      const u = queue.shift();
      for (const v of adj.get(u) || []) if (!depth.has(v)) { depth.set(v, depth.get(u) + 1); queue.push(v); }
    }
    const lastCol = Math.max(...depth.values()) + 1;
    nodes.forEach((n) => { if (!depth.has(n.id)) depth.set(n.id, lastCol); });

    const cols = new Map();
    nodes.forEach((n) => {
      const d = depth.get(n.id);
      if (!cols.has(d)) cols.set(d, []);
      cols.get(d).push(n);
    });
    const colKeys = [...cols.keys()].sort((a, b) => a - b);
    const maxRows = Math.max(...[...cols.values()].map((c) => c.length));
    const gapX = maxR * 2 + 100;
    const gapY = maxR * 2 + 64;
    const padL = maxR + 70, padR = maxR + 30, padT = maxR + 70, padB = maxR + 34;
    const width = padL + padR + (colKeys.length - 1) * gapX;
    const height = padT + padB + (maxRows - 1) * gapY;

    const pos = {};
    colKeys.forEach((d, ci) => {
      const list = cols.get(d);
      list.forEach((n, i) => {
        pos[n.id] = { x: padL + ci * gapX, y: padT + (maxRows - 1) * gapY / 2 + (i - (list.length - 1) / 2) * gapY };
      });
    });

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edgeSet = new Set(edges.map((e) => e.from + '\u0001' + e.to));
    const norm = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
    let parts = '';

    edges.forEach((e, idx) => {
      const a = pos[e.from], b = pos[e.to];
      const ra = byId.get(e.from).r, rb = byId.get(e.to).r;
      const label = esc(e.labels.join(', '));
      const cls = 'edge' + (e.dashed ? ' eps' : '');
      if (e.from === e.to) {
        const top = a.y - ra;
        parts += `<path class="${cls}" d="M ${a.x - 14} ${top + 3} C ${a.x - 34} ${top - 42}, ${a.x + 34} ${top - 42}, ${a.x + 14} ${top + 3}" marker-end="url(#arr-${id})"/>`;
        parts += `<text class="elabel" x="${a.x}" y="${top - 34}">${label}</text>`;
        return;
      }
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const reverse = edgeSet.has(e.to + '\u0001' + e.from);
      const back = depth.get(e.to) <= depth.get(e.from);
      const skip = Math.abs(depth.get(e.to) - depth.get(e.from)) > 1;
      let c = 0;
      if (reverse) c = 38;
      else if (skip || back) c = (idx % 2 ? 1 : -1) * 52;
      const cx = (a.x + b.x) / 2 + nx * c, cy = (a.y + b.y) / 2 + ny * c;
      const [sx, sy] = norm(cx - a.x, cy - a.y);
      const [ex, ey] = norm(cx - b.x, cy - b.y);
      const S = { x: a.x + sx * ra, y: a.y + sy * ra };
      const E = { x: b.x + ex * (rb + 4), y: b.y + ey * (rb + 4) };
      parts += `<path class="${cls}" d="M ${S.x} ${S.y} Q ${cx} ${cy} ${E.x} ${E.y}" marker-end="url(#arr-${id})"/>`;
      const lx = 0.25 * S.x + 0.5 * cx + 0.25 * E.x, ly = 0.25 * S.y + 0.5 * cy + 0.25 * E.y;
      const side = c === 0 ? -1 : Math.sign(c);
      parts += `<text class="elabel" x="${lx + nx * side * 12}" y="${ly + ny * side * 12 + 4}">${label}</text>`;
    });

    nodes.forEach((n) => {
      const p = pos[n.id];
      const klass = 'node' + (n.dead ? ' is-dead' : '');
      parts += `<g class="${klass}" data-id="${esc(n.id)}">
        <circle class="body" cx="${p.x}" cy="${p.y}" r="${n.r}"/>
        ${n.final ? `<circle class="ring" cx="${p.x}" cy="${p.y}" r="${n.r - 6}"/>` : ''}
        <text x="${p.x}" y="${p.y}">${esc(n.label)}</text>
      </g>`;
    });

    const sp = pos[startId], sr = byId.get(startId).r;
    parts += `<path class="start-arrow" d="M ${sp.x - sr - 52} ${sp.y} L ${sp.x - sr - 4} ${sp.y}" marker-end="url(#arr-${id})"/>`;

    host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="State diagram with ${nodes.length} states">
      <defs><marker id="arr-${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#1c4a41"/></marker></defs>
      ${parts}</svg>`;
    return pos;
  }

  function groupEdges(pairs) {
    // pairs: [from, to, label]
    const map = new Map();
    pairs.forEach(([f, t, l]) => {
      const k = f + '\u0001' + t;
      if (!map.has(k)) map.set(k, { from: f, to: t, labels: [] });
      if (!map.get(k).labels.includes(l)) map.get(k).labels.push(l);
    });
    return [...map.values()].map((e) => ({ ...e, dashed: e.labels.every((l) => l === EPS) }));
  }

  /* ---------------- Rendering results ---------------- */
  let current = null; // { nfa, dfa, nfaGraph, dfaGraph }

  function render(nfa, dfa) {
    // Stats
    const finals = dfa.dstates.filter((d) => d.final).length;
    const possible = Math.pow(2, nfa.states.length);
    $('#stats').innerHTML = `
      <div class="stat"><b>${nfa.states.length}</b><span>states in the NFA</span></div>
      <div class="stat"><b>${dfa.dstates.length}</b><span>states in the DFA, out of ${possible.toLocaleString()} possible subsets</span></div>
      <div class="stat"><b>${dfa.dstates.length * nfa.alphabet.length}</b><span>DFA transitions, one per state and symbol</span></div>
      <div class="stat"><b>${finals}</b><span>accepting ${finals === 1 ? 'state' : 'states'} in the DFA</span></div>`;

    // ε-closure table
    $('#closure-table').innerHTML = `<div class="table-scroll"><table class="data-table">
      <thead><tr><th scope="col">NFA state</th><th scope="col">ε-closure</th></tr></thead>
      <tbody>${dfa.closures.map((c) => `<tr><th scope="row">${esc(c.q)}</th><td>${esc(stateKey(c.set))}</td></tr>`).join('')}</tbody>
    </table></div>`;

    // DFA table
    const rows = dfa.dstates.map((d) => {
      const tags = (d.start ? '<span class="tag tag-start">start</span>' : '') +
        (d.final ? '<span class="tag tag-final">accept</span>' : '') +
        (d.dead ? '<span class="tag tag-dead">dead</span>' : '');
      const cells = nfa.alphabet.map((a) => `<td>${esc(dfa.dtrans.get(d.key)[a])}</td>`).join('');
      return `<tr class="${d.final ? 'is-final' : ''}"><th scope="row">${tags}${esc(d.key)}</th>${cells}</tr>`;
    }).join('');
    $('#dfa-table').innerHTML = `<div class="table-scroll"><table class="data-table">
      <thead><tr><th scope="col">DFA state</th>${nfa.alphabet.map((a) => `<th scope="col">On ${esc(a)}</th>`).join('')}</tr></thead>
      <tbody>${rows}</tbody></table></div>`;

    // Diagrams
    const nfaNodes = nfa.states.map((s) => ({ id: s, label: s, final: nfa.finals.has(s) }));
    const nfaPairs = [];
    nfa.trans.forEach((targets, key) => {
      const [from, sym] = key.split('\u0000');
      targets.forEach((t) => nfaPairs.push([from, t, sym]));
    });
    const nfaEdges = groupEdges(nfaPairs);
    const nfaPos = drawGraph($('#nfa-svg'), nfaNodes, nfaEdges, nfa.start);

    const dfaNodes = dfa.dstates.map((d) => ({ id: d.key, label: d.key, final: d.final, dead: d.dead }));
    const dfaPairs = [];
    dfa.dtrans.forEach((m, from) => nfa.alphabet.forEach((a) => dfaPairs.push([from, m[a], a])));
    const dfaEdges = groupEdges(dfaPairs);
    const startKey = dfa.dstates.find((d) => d.start).key;
    const dfaPos = drawGraph($('#dfa-svg'), dfaNodes, dfaEdges, startKey);

    // Trace
    const byState = new Map();
    dfa.steps.forEach((s) => { if (!byState.has(s.T)) byState.set(s.T, []); byState.get(s.T).push(s); });
    $('#trace').innerHTML = [...byState.entries()].map(([T, list], i) => `
      <details${i < 2 ? ' open' : ''}>
        <summary>Processing ${esc(T)}</summary>
        <div class="trace-body">
          ${list.map((s) => `<div class="trace-line">
            <span>On <b>${esc(s.a)}</b></span>
            <code>move(${esc(s.T)}, ${esc(s.a)}) = ${esc(s.mv)}</code>
            <span class="to">then ε-closure</span>
            <code>${esc(s.cl)}</code>
            ${s.isNew ? '<span class="badge-new">new state</span>' : ''}
          </div>`).join('')}
        </div>
      </details>`).join('');

    // Minimized DFA
    const min = dfa.minimized;
    let minNodes = [], minEdges = [], minPos = {};
    if (min) {
      $('#min-dfa-summary').textContent = min.already_minimal
        ? `This DFA is already minimal (${min.minimized_count} states). No equivalent states could be merged.`
        : `Reduced from ${min.original_count} states down to ${min.minimized_count} states by merging equivalent states.`;

      $('#partition-steps').innerHTML = min.partition_steps.map((ps) => `
        <div class="partition-step">
          <strong>${esc(ps.label)}</strong>
          <div class="partition-groups">
            ${ps.groups.map((g) => `<span class="partition-pill">${esc(g)}</span>`).join('')}
          </div>
        </div>`).join('');

      const minRows = min.dstates.map((d) => {
        const tags = (d.start ? '<span class="tag tag-start">start</span>' : '') +
          (d.final ? '<span class="tag tag-final">accept</span>' : '') +
          (d.dead ? '<span class="tag tag-dead">dead</span>' : '');
        const cells = nfa.alphabet.map((a) => `<td>${esc(min.transitions[d.key][a])}</td>`).join('');
        return `<tr class="${d.final ? 'is-final' : ''}"><th scope="row">${tags}${esc(d.key)}</th>${cells}</tr>`;
      }).join('');
      $('#min-dfa-table').innerHTML = `<div class="table-scroll"><table class="data-table">
        <thead><tr><th scope="col">Minimized state</th>${nfa.alphabet.map((a) => `<th scope="col">On ${esc(a)}</th>`).join('')}</tr></thead>
        <tbody>${minRows}</tbody></table></div>`;

      minNodes = min.dstates.map((d) => ({ id: d.key, label: d.key, final: d.final, dead: d.dead }));
      const minPairs = [];
      Object.entries(min.transitions).forEach(([from, m]) => nfa.alphabet.forEach((a) => minPairs.push([from, m[a], a])));
      minEdges = groupEdges(minPairs);
      minPos = drawGraph($('#min-dfa-svg'), minNodes, minEdges, min.start_state);
    }

    current = {
      nfa, dfa,
      nfaNodes, nfaEdges, nfaPos,
      dfaNodes, dfaEdges, dfaPos, startKey,
      min, minNodes, minEdges, minPos,
    };

    // Enable simulator & batch tester
    $('#sim-input').disabled = false;
    $('#sim-run').disabled = false;
    $('#batch-input').disabled = false;
    $('#batch-run').disabled = false;
    $('#sim-hint').textContent = 'Type a string using the symbols in Σ, then run it through the DFA.';
    $('#sim-out').innerHTML = '';
    $('#batch-out').innerHTML = '';
    $('#results').hidden = false;
  }

  /* ---------------- Simulator ---------------- */
  let lastPath = null;
  let playTimer = null;

  function tokenize(str, alphabet) {
    if (alphabet.every((a) => a.length === 1)) return [...str.trim()];
    return str.trim().split(/[\s,]+/).filter(Boolean);
  }

  function setActive(key) {
    document.querySelectorAll('#dfa-svg .node').forEach((g) => g.classList.toggle('is-active', g.dataset.id === key));
  }

  function runString(str) {
    const { nfa, dfa, startKey } = current;
    const tokens = tokenize(str, nfa.alphabet);
    const path = [startKey];
    const symbols = [];
    let cur = startKey;
    for (const tk of tokens) {
      if (!nfa.alphabet.includes(tk)) {
        return { error: `“${tk}” is not in the alphabet {${nfa.alphabet.join(', ')}}.` };
      }
      cur = dfa.dtrans.get(cur)[tk];
      symbols.push(tk);
      path.push(cur);
    }
    return { path, symbols, accepted: dfa.dstates.find((d) => d.key === cur).final };
  }

  function showRun(str) {
    const out = $('#sim-out');
    clearInterval(playTimer);
    const res = runString(str);
    if (res.error) {
      out.innerHTML = `<p class="verdict no">Can’t run that string</p><p class="sim-note">${esc(res.error)}</p>`;
      $('#sim-play').disabled = true;
      lastPath = null;
      setActive(null);
      return;
    }
    lastPath = res.path;
    const finals = new Set(current.dfa.dstates.filter((d) => d.final).map((d) => d.key));
    const chips = res.path.map((k, i) => {
      const sym = i > 0 ? `<span class="sym" aria-hidden="true">${esc(res.symbols[i - 1])} →</span>` : '';
      return `${sym}<button type="button" class="chip${finals.has(k) ? ' is-final' : ''}" data-i="${i}" data-key="${esc(k)}">${esc(k)}</button>`;
    }).join('');
    out.innerHTML = `
      <p class="verdict ${res.accepted ? 'ok' : 'no'}">${res.accepted ? 'Accepted' : 'Rejected'}${str.trim() === '' ? ' (empty string)' : ''}</p>
      <div class="path" role="group" aria-label="DFA path">${chips}</div>
      <p class="sim-note">${res.accepted ? 'The path ends in an accepting state (gold).' : 'The path ends in a non-accepting state.'} Select a state to highlight it in the diagram.</p>`;
    $('#sim-play').disabled = false;
    out.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => {
      out.querySelectorAll('.chip').forEach((c) => c.classList.remove('is-current'));
      b.classList.add('is-current');
      setActive(b.dataset.key);
    }));
    setActive(res.path[res.path.length - 1]);
    const lastChip = out.querySelectorAll('.chip');
    if (lastChip.length) lastChip[lastChip.length - 1].classList.add('is-current');
  }

  function replay() {
    if (!lastPath) return;
    clearInterval(playTimer);
    const chips = [...document.querySelectorAll('#sim-out .chip')];
    let i = 0;
    const step = () => {
      chips.forEach((c) => c.classList.remove('is-current'));
      chips[i].classList.add('is-current');
      setActive(lastPath[i]);
      i++;
      if (i >= lastPath.length) clearInterval(playTimer);
    };
    step();
    playTimer = setInterval(step, reduceMotion ? 300 : 700);
    $('#dfa-svg').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  /* ---------------- JFLAP export ---------------- */
  function buildJff(nodes, edges, pos, startId) {
    const index = new Map(nodes.map((n, i) => [n.id, i]));
    let x = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<structure>\n  <type>fa</type>\n  <automaton>\n';
    nodes.forEach((n, i) => {
      x += `    <state id="${i}" name="${esc(n.label)}">\n      <x>${Math.round(pos[n.id].x)}</x>\n      <y>${Math.round(pos[n.id].y)}</y>\n`;
      if (n.id === startId) x += '      <initial/>\n';
      if (n.final) x += '      <final/>\n';
      x += '    </state>\n';
    });
    edges.forEach((e) => {
      e.labels.forEach((l) => {
        const read = l === EPS ? '<read/>' : `<read>${esc(l)}</read>`;
        x += `    <transition>\n      <from>${index.get(e.from)}</from>\n      <to>${index.get(e.to)}</to>\n      ${read}\n    </transition>\n`;
      });
    });
    return x + '  </automaton>\n</structure>\n';
  }

  function download(name, text, type = 'application/xml') {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------------- Batch Equivalence Tester ---------------- */
  function nfaAcceptsLocal(nfa, tokens) {
    const get = (s, a) => nfa.trans.get(s + '\u0000' + a) || new Set();
    const closure = (seed) => {
      const seen = new Set(seed);
      const stack = [...seed];
      while (stack.length) {
        const u = stack.pop();
        for (const v of get(u, EPS)) if (!seen.has(v)) { seen.add(v); stack.push(v); }
      }
      return seen;
    };
    for (const tk of tokens) {
      if (!nfa.alphabet.includes(tk)) return { ok: false, error: `Symbol “${tk}” is not in alphabet.` };
    }
    let cur = closure([nfa.start]);
    for (const tk of tokens) {
      const moved = new Set();
      cur.forEach((s) => get(s, tk).forEach((t) => moved.add(t)));
      cur = closure(moved);
    }
    return { ok: [...cur].some((s) => nfa.finals.has(s)), error: null };
  }

  async function runBatchTest() {
    if (!current) return;
    const raw = $('#batch-input').value;
    const items = raw.split(',').map((s) => s.trim()).filter((_, i, arr) => arr.length > 0);
    if (!items.length) return;

    let batchRes = null;
    try {
      const dfaTransObj = {};
      current.dfa.dtrans.forEach((v, k) => { dfaTransObj[k] = v; });
      const resp = await fetch('/test-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nfa: current.nfa.apiPayload,
          dfa_transitions: dfaTransObj,
          dfa_start_state: current.startKey,
          dfa_final_states: current.dfa.dstates.filter((d) => d.final).map((d) => d.key),
          strings: items,
        }),
      });
      if (resp.ok) {
        const json = await resp.json();
        if (json.success) batchRes = json;
      }
    } catch (_) { /* fall back to local */ }

    if (!batchRes) {
      const results = items.map((s) => {
        const clean = (s === EPS || /^epsilon$/i.test(s) || s === '""' || s === "''") ? '' : s;
        const tokens = tokenize(clean, current.nfa.alphabet);
        const nfaR = nfaAcceptsLocal(current.nfa, tokens);
        const dfaR = runString(clean);
        const err = nfaR.error || dfaR.error;
        return {
          input: clean === '' ? 'ε (empty)' : clean,
          nfa_accepted: err ? null : nfaR.ok,
          dfa_accepted: err ? null : dfaR.accepted,
          equivalent: err ? false : (nfaR.ok === dfaR.accepted),
          path: dfaR.path || [],
          error: err,
        };
      });
      batchRes = { results, all_equivalent: results.every((r) => r.equivalent) };
    }

    const rows = batchRes.results.map((r) => {
      if (r.error) {
        return `<tr><td><code>${esc(r.input)}</code></td><td colspan="3" class="eq-no">${esc(r.error)}</td></tr>`;
      }
      return `<tr>
        <td><code>${esc(r.input)}</code></td>
        <td>${r.nfa_accepted ? 'Accept' : 'Reject'}</td>
        <td>${r.dfa_accepted ? 'Accept' : 'Reject'}</td>
        <td class="${r.equivalent ? 'eq-ok' : 'eq-no'}">${r.equivalent ? '✓ Equivalent' : '✗ Mismatch'}</td>
      </tr>`;
    }).join('');

    $('#batch-out').innerHTML = `
      <p class="batch-summary ${batchRes.all_equivalent ? 'ok' : 'no'}">
        ${batchRes.all_equivalent
          ? `All ${batchRes.results.length} test strings matched between NFA and DFA!`
          : 'Some test strings had errors or mismatches.'}
      </p>
      <table class="batch-table">
        <thead><tr><th>Input</th><th>NFA Verdict</th><th>DFA Verdict</th><th>Equivalence</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  /* ---------------- JFLAP (.jff) Import ---------------- */
  function importJffFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const doc = new DOMParser().parseFromString(reader.result, 'application/xml');
        const stateEls = [...doc.querySelectorAll('automaton > state')];
        if (!stateEls.length) {
          showErrors(['No <state> elements found in the uploaded .jff file.']);
          return;
        }
        const idToName = new Map();
        const states = [];
        const finals = [];
        let start = '';
        stateEls.forEach((el) => {
          const id = el.getAttribute('id');
          const name = (el.getAttribute('name') || `q${id}`).trim();
          idToName.set(id, name);
          states.push(name);
          if (el.querySelector('initial')) start = name;
          if (el.querySelector('final')) finals.push(name);
        });

        const alphabetSet = new Set();
        const grouped = new Map();
        [...doc.querySelectorAll('automaton > transition')].forEach((tr) => {
          const from = idToName.get(tr.querySelector('from')?.textContent?.trim());
          const to = idToName.get(tr.querySelector('to')?.textContent?.trim());
          const readEl = tr.querySelector('read');
          const sym = readEl && readEl.textContent.trim() !== '' ? readEl.textContent.trim() : EPS;
          if (!from || !to) return;
          if (sym !== EPS) alphabetSet.add(sym);
          const key = from + '\u0000' + sym;
          if (!grouped.has(key)) grouped.set(key, []);
          grouped.get(key).push(to);
        });

        $('#states').value = states.join(', ');
        $('#alphabet').value = [...alphabetSet].join(', ');
        $('#start').value = start || states[0];
        $('#finals').value = finals.join(', ');
        rowsHost.innerHTML = '';
        grouped.forEach((targets, key) => {
          const [from, sym] = key.split('\u0000');
          addRow(from, sym, targets.join(', '));
        });
        if (!rowsHost.children.length) addRow();
        document.querySelectorAll('.preset').forEach((b) => b.classList.remove('is-active'));
        clearErrors();
      } catch (err) {
        showErrors([`Could not parse JFLAP file: ${err.message}`]);
      }
    };
    reader.readAsText(file);
  }

  /* ---------------- Wiring ---------------- */
  $('#nfa-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors();
    const { nfa, errors } = readInput();
    if (errors) { showErrors(errors); errBox.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); return; }
    const dfa = await convertViaBackend(nfa);
    render(nfa, dfa);
    $('#results').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
  });

  $('#add-row').addEventListener('click', () => addRow().querySelector('.t-from').focus());
  $('#add-eps').addEventListener('click', () => addRow('', EPS, '').querySelector('.t-from').focus());
  $('#clear-all').addEventListener('click', () => {
    ['#states', '#alphabet', '#start', '#finals'].forEach((s) => { $(s).value = ''; });
    rowsHost.innerHTML = '';
    addRow();
    document.querySelectorAll('.preset').forEach((b) => b.classList.remove('is-active'));
    clearErrors();
    $('#states').focus();
  });
  document.querySelectorAll('.preset').forEach((b) => b.addEventListener('click', () => loadPreset(b.dataset.preset)));

  $('#import-jff').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) importJffFile(file);
    e.target.value = '';
  });

  $('#sim-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (current) showRun($('#sim-input').value);
  });
  $('#sim-play').addEventListener('click', replay);
  $('#batch-run').addEventListener('click', runBatchTest);

  $('#export-nfa').addEventListener('click', () => {
    if (!current) return;
    download('input_nfa.jff', buildJff(current.nfaNodes, current.nfaEdges, current.nfaPos, current.nfa.start));
  });
  $('#export-dfa').addEventListener('click', () => {
    if (!current) return;
    download('converted_dfa.jff', buildJff(current.dfaNodes, current.dfaEdges, current.dfaPos, current.startKey));
  });
  $('#export-min-dfa').addEventListener('click', () => {
    if (!current || !current.min) return;
    download('minimized_dfa.jff', buildJff(current.minNodes, current.minEdges, current.minPos, current.min.start_state));
  });
  $('#export-json').addEventListener('click', () => {
    if (!current) return;
    const dfaTransObj = {};
    current.dfa.dtrans.forEach((v, k) => { dfaTransObj[k] = v; });
    const payload = {
      dfa: {
        states: current.dfa.dstates.map((d) => d.key),
        alphabet: current.nfa.alphabet,
        start_state: current.startKey,
        final_states: current.dfa.dstates.filter((d) => d.final).map((d) => d.key),
        transitions: dfaTransObj,
      },
      minimized_dfa: current.min || null,
    };
    download('converted_dfa.json', JSON.stringify(payload, null, 2), 'application/json');
  });

  // Initial state: the first example is loaded without scrolling.
  (function init() {
    const p = PRESETS.ends01;
    p.trans.forEach(([f, s, t]) => addRow(f, s, t));
    document.querySelector('[data-preset="ends01"]').classList.add('is-active');
    $('#sim-input').placeholder = `For example ${p.sample}`;
  })();
})();
