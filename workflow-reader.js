// ComfyUI workflow reader: extraction from json/png/webp/mp4 and a read-only graph view.
// Classic script (works from file://). Exposes window.WorkflowReader = { extract, fromText, createView }.
(() => {
const NS = 'http://www.w3.org/2000/svg';
const TITLE_H = 26, SLOT_H = 20, MIN_W = 80;
const CONTROL = new Set(['fixed', 'increment', 'decrement', 'randomize']);
const TYPE_COLORS = { MODEL:'#B39DDB', CLIP:'#FFD500', VAE:'#FF6E6E', CONDITIONING:'#FFA931', LATENT:'#FF9CF9', IMAGE:'#64B5F6', MASK:'#81C784',
  CONTROL_NET:'#00D78D', CLIP_VISION:'#A8DADC', CLIP_VISION_OUTPUT:'#ad7452', STYLE_MODEL:'#C2FFAE', NOISE:'#B0B0B0', SAMPLER:'#ECB4B4',
  SIGMAS:'#CDFFCD', GUIDER:'#66FFFF', INT:'#6fa88f', FLOAT:'#7dbd8f', STRING:'#8fae7a', BOOLEAN:'#69b38a', AUDIO:'#9a8cff', VIDEO:'#4dd0e1' };
const API_NAME_TYPES = { positive:'CONDITIONING', negative:'CONDITIONING', conditioning:'CONDITIONING', latent_image:'LATENT', samples:'LATENT', pixels:'IMAGE', images:'IMAGE' };
const typeColor = t => TYPE_COLORS[String(t).toUpperCase()] || '#9A9';
const td = new TextDecoder('utf-8'), tl = new TextDecoder('latin1');
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const fmt = v => typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v);

// ---------- extraction ----------
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

async function pngTexts(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = {};
  for (let p = 8; p + 8 <= b.length;) {
    const len = dv.getUint32(p), type = tl.decode(b.subarray(p + 4, p + 8)), d = b.subarray(p + 8, p + 8 + len);
    p += 12 + len;
    const z = d.indexOf(0), key = tl.decode(d.subarray(0, z));
    if (type === 'tEXt') out[key] = tl.decode(d.subarray(z + 1));
    else if (type === 'zTXt') out[key] = tl.decode(await inflate(d.subarray(z + 2)));
    else if (type === 'iTXt') {
      let q = d.indexOf(0, z + 3) + 1; q = d.indexOf(0, q) + 1;
      const t = d.subarray(q);
      out[key] = td.decode(d[z + 1] ? await inflate(t) : t);
    } else if (type === 'IEND') break;
  }
  return out;
}

// End index (exclusive) of the JSON object starting at s[i] === '{', or -1.
function jsonEnd(s, i) {
  let depth = 0, str = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (str) { if (c === '\\') j++; else if (c === '"') str = false; }
    else if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return -1;
}

// ComfyUI webp: EXIF strings like "workflow:{...}" / "prompt:{...}"
function webpTexts(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = {};
  for (let p = 12; p + 8 <= b.length;) {
    const type = tl.decode(b.subarray(p, p + 4)), len = dv.getUint32(p + 4, true);
    if (type === 'EXIF') {
      const s = td.decode(b.subarray(p + 8, p + 8 + len));
      for (const k of ['workflow', 'prompt']) {
        const i = s.indexOf(k + ':{');
        const e = i < 0 ? -1 : jsonEnd(s, i + k.length + 1);
        if (e > 0) out[k] = s.slice(i + k.length + 1, e);
      }
    }
    p += 8 + len + (len & 1);
  }
  return out;
}

// MP4/MOV metadata (ffmpeg movflags=use_metadata_tags: moov/[udta/]meta with keys + ilst)
function mp4Texts(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = {};
  const boxes = (s, e) => {
    const r = [];
    for (let p = s; p + 8 <= e;) {
      let size = dv.getUint32(p), h = 8;
      if (size === 1) { size = Number(dv.getBigUint64(p + 8)); h = 16; } else if (size === 0) size = e - p;
      if (size < h) break;
      r.push({ type: tl.decode(b.subarray(p + 4, p + 8)), s: p + h, e: Math.min(p + size, e) });
      p += size;
    }
    return r;
  };
  const find = (list, t) => list.filter(x => x.type === t);
  const readMeta = meta => {
    const s = tl.decode(b.subarray(meta.s + 4, meta.s + 8)) === 'hdlr' ? meta.s : meta.s + 4;
    const ch = boxes(s, meta.e), names = [];
    for (const keys of find(ch, 'keys')) {
      let p = keys.s + 8;
      for (let i = 0, n = dv.getUint32(keys.s + 4); i < n; i++) { const sz = dv.getUint32(p); names.push(td.decode(b.subarray(p + 8, p + sz))); p += sz; }
    }
    for (const ilst of find(ch, 'ilst')) for (const it of boxes(ilst.s, ilst.e)) {
      const data = find(boxes(it.s, it.e), 'data')[0];
      if (data) out[names[dv.getUint32(it.s - 4) - 1] ?? it.type] = td.decode(b.subarray(data.s + 8, data.e));
    }
  };
  for (const moov of find(boxes(0, b.length), 'moov')) {
    const ch = boxes(moov.s, moov.e);
    find(ch, 'meta').forEach(readMeta);
    for (const udta of find(ch, 'udta')) find(boxes(udta.s, udta.e), 'meta').forEach(readMeta);
  }
  return out;
}

const isWorkflow = o => o && typeof o === 'object' && Array.isArray(o.nodes);
const isPrompt = o => o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length > 0 && Object.values(o).every(n => n && n.class_type);
function parseMaybe(v) {
  for (let i = 0; i < 3 && typeof v === 'string'; i++) { try { v = JSON.parse(v); } catch { return null; } }
  return v;
}
function pick(texts) {
  let workflow = null, prompt = null;
  for (const v of Object.values(texts)) {
    const o = parseMaybe(v);
    if (!o || typeof o !== 'object') continue;
    if (isWorkflow(o)) workflow ??= o;
    else if (isPrompt(o)) prompt ??= o;
    else {
      const w = parseMaybe(o.workflow), p = parseMaybe(o.prompt);
      if (isWorkflow(w)) workflow ??= w;
      if (isPrompt(p)) prompt ??= p;
    }
  }
  return workflow || prompt ? { workflow, prompt } : null;
}

// Last resort for unknown containers (webm/mkv tags, other tools): find a JSON object holding "nodes".
function scan(b) {
  const parts = b.length <= 64e6 ? [b] : [b.subarray(0, 32e6), b.subarray(b.length - 32e6)];
  for (const part of parts) {
    const s = td.decode(part);
    for (let i = s.indexOf('"nodes"'); i >= 0; i = s.indexOf('"nodes"', i + 7)) {
      for (let j = i; j >= 0 && j > i - 4000; j--) {
        if (s[j] !== '{') continue;
        const e = jsonEnd(s, j);
        if (e < 0) continue;
        try { const o = JSON.parse(s.slice(j, e)); if (isWorkflow(o) && o.links) return { workflow: o, prompt: null }; } catch {}
      }
    }
  }
  return null;
}

// Uint8Array of a file -> { workflow, prompt } (either may be null), or null when nothing is embedded.
async function extract(b) {
  const sig = (a, z) => tl.decode(b.subarray(a, z));
  let texts = {};
  if (b[0] === 0x89 && sig(1, 4) === 'PNG') texts = await pngTexts(b);
  else if (sig(0, 4) === 'RIFF' && sig(8, 12) === 'WEBP') texts = webpTexts(b);
  else if (sig(4, 8) === 'ftyp') texts = mp4Texts(b);
  let r = pick(texts);
  if (!r && b.length < 64e6) r = fromText(td.decode(b));
  return r ?? scan(b);
}
const fromText = text => pick({ text: text.replace(/^﻿/, '') });

// ---------- graph model ----------
const xy = p => [Number(p?.[0] ?? p?.x ?? 0), Number(p?.[1] ?? p?.y ?? 0)];

function normLinks(links) {
  return (links || []).filter(Boolean).map(l => Array.isArray(l)
    ? { id: l[0], o: l[1], os: l[2], t: l[3], ts: l[4], type: l[5] }
    : { id: l.id, o: l.origin_id, os: l.origin_slot, t: l.target_id, ts: l.target_slot, type: l.type });
}

function widgetsOf(n, ins, apiIn) {
  const named = n.widgets_values_named, vals = n.widgets_values;
  if (named && typeof named === 'object') return Object.entries(named).map(([k, v]) => {
    const i = ins.find(i => i.widget === k);
    return { name: i?.label || k, value: v, linked: i?.link != null };
  });
  if (vals == null) return [];
  if (!Array.isArray(vals)) return Object.entries(vals).map(([k, v]) => ({ name: k, value: v }));
  let names = ins.filter(i => i.widget).map(i => ({ name: i.label || i.widget, linked: i.link != null }));
  if (!names.length && apiIn) names = Object.keys(apiIn).filter(k => !Array.isArray(apiIn[k])).map(k => ({ name: k }));
  const out = [];
  let vi = 0;
  for (const nm of names) {
    if (vi >= vals.length) break;
    const v = vals[vi++];
    out.push({ name: nm.name, value: v, linked: nm.linked });
    if (typeof v === 'number' && CONTROL.has(vals[vi])) vi++;
  }
  for (; vi < vals.length; vi++) out.push({ name: '', value: vals[vi] });
  return out;
}

function buildUI(doc, g, path) {
  const nodes = [];
  for (const n of g.nodes || []) {
    const def = doc.defs.get(n.type);
    const [x, y] = xy(n.pos), [w, h] = xy(n.size);
    const ins = (n.inputs || []).map((i, idx) => ({ idx, label: i.label || i.localized_name || i.name, type: i.type, link: i.link, widget: i.widget?.name }));
    nodes.push({
      id: n.id, raw: n, x, y, w: w || 200, h: h || 40, mode: n.mode || 0, collapsed: !!n.flags?.collapsed, color: n.color, bgcolor: n.bgcolor,
      title: n.title || def?.name || n.type, type: def ? 'Subgraph · ' + (def.name || n.type) : n.type,
      inputs: ins.filter(i => !i.widget || i.link != null),
      outputs: (n.outputs || []).map((o, idx) => ({ idx, label: o.label || o.localized_name || o.name, type: o.type })),
      widgets: widgetsOf(n, ins, doc.prompt?.[[...path, n.id].join(':')]?.inputs),
      sub: def ? { def, path: [...path, n.id] } : null,
    });
  }
  const io = (box, id, title, list, side) => {
    if (!box) return;
    const [x, y, w, h] = box.bounding;
    const slots = (list || []).map((s, idx) => ({ idx, label: s.label || s.name, type: s.type }));
    nodes.push({ id, x, y, w, h, title, type: title, mode: 0, pseudo: true, color: '#2a3a4a', bgcolor: '#26303a', widgets: [], inputs: side === 'in' ? slots : [], outputs: side === 'out' ? slots : [] });
  };
  io(g.inputNode, -10, 'Subgraph inputs', g.inputs, 'out');
  io(g.outputNode, -20, 'Subgraph outputs', g.outputs, 'in');
  const links = normLinks(g.links);
  if (!path.length) for (const u of g.extra?.ue_links || [])
    links.push({ o: u.upstream, os: u.upstream_slot, t: u.downstream, ts: u.downstream_slot, type: u.type, ue: true });
  return { nodes, links, groups: (g.groups || []).map(gr => ({ title: gr.title, b: gr.bounding, color: gr.color, size: gr.font_size })) };
}

function buildAPI(p) {
  const depth = {};
  const d = id => {
    if (depth[id] != null) return depth[id];
    depth[id] = 0;
    let m = 0;
    for (const v of Object.values(p[id].inputs || {})) if (Array.isArray(v) && p[v[0]]) m = Math.max(m, d(String(v[0])) + 1);
    return depth[id] = m;
  };
  const outs = {}, links = [];
  const nodes = Object.keys(p).map(id => {
    const n = p[id], inputs = [], widgets = [];
    for (const [k, v] of Object.entries(n.inputs || {})) {
      if (Array.isArray(v) && v.length === 2 && p[v[0]]) {
        const type = API_NAME_TYPES[k] || k.toUpperCase();
        inputs.push({ idx: inputs.length, label: k, type });
        links.push({ o: String(v[0]), os: v[1], t: id, ts: inputs.length - 1, type });
        outs[v[0]] = Math.max(outs[v[0]] ?? 0, v[1] + 1);
      } else widgets.push({ name: k, value: v });
    }
    d(id);
    return { id, raw: n, title: n._meta?.title || n.class_type, type: n.class_type, mode: 0, inputs, widgets };
  });
  const colY = {};
  nodes.sort((a, b) => depth[a.id] - depth[b.id] || Number(a.id) - Number(b.id) || 0);
  for (const n of nodes) {
    n.outputs = Array.from({ length: outs[n.id] || 0 }, (_, i) => ({ idx: i, label: '#' + i, type: links.find(l => l.o === n.id && l.os === i)?.type }));
    const c = depth[n.id];
    n.w = 300;
    n.h = Math.max(n.inputs.length, n.outputs.length) * SLOT_H + 8 + Math.min(n.widgets.length, 10) * 22 + 6;
    n.x = c * 380;
    n.y = (colY[c] ?? 0) + TITLE_H;
    colY[c] = n.y + n.h + 30;
  }
  return { nodes, links, groups: [] };
}

// ---------- drawing helpers ----------
function el(tag, attrs, parent) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.appendChild(e);
  return e;
}
// Node-local y of slot i (nodes are drawn at their own origin and moved with a transform).
const slotY = (n, i) => n.collapsed ? -TITLE_H / 2 : 4 + i * SLOT_H + SLOT_H / 2;
const cctx = document.createElement('canvas').getContext('2d');
function isLight(color) {
  cctx.fillStyle = '#000';
  cctx.fillStyle = color;
  const s = cctx.fillStyle;
  const rgb = s[0] === '#' ? [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16)) : s.match(/[\d.]+/g).slice(0, 3).map(Number);
  const [r, g, b] = rgb.map(c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179;
}
const isText = w => typeof w.value === 'string' && (w.value.includes('\n') || w.value.length > 60);
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isGrid = v => Array.isArray(v) && v.length > 0 && v.every(isRecord);
const structRows = v => isGrid(v) ? v.length + 1 : isRecord(v) ? Object.keys(v).length : 0;
const sameVal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A dict shows as key/value rows; a list of dicts as a table with one column per key.
// With `diff`, the cells that differ from `o` (the other workflow's value) are marked.
function structHTML(v, o, diff) {
  const td = (x, y) => `<td${diff && !sameVal(x, y) ? ' class="chg"' : ''}>${esc(fmt(x))}</td>`;
  if (isGrid(v)) {
    const keys = [...new Set(v.flatMap(Object.keys))];
    return `<table><tr>${keys.map(k => `<th>${esc(k)}</th>`).join('')}</tr>${v.map((r, i) => `<tr>${keys.map(k => td(r[k], o?.[i]?.[k])).join('')}</tr>`).join('')}</table>`;
  }
  return `<table>${Object.entries(v).map(([k, x]) => `<tr><th>${esc(k)}</th>${td(x, o?.[k])}</tr>`).join('')}</table>`;
}

// Marks the words of `a` missing from `b` (longest common subsequence of words and spaces).
function wordDiffHTML(a, b) {
  const x = a.split(/(\s+)/), y = b.split(/(\s+)/), n = x.length, m = y.length, W = m + 1;
  if (n * m > 4e6) return `<mark>${esc(a)}</mark>`;
  const L = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i * W + j] = x[i] === y[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  let out = '', i = 0, j = 0;
  while (i < n) {
    if (j < m && x[i] === y[j]) { out += esc(x[i]); i++; j++; }
    else if (j < m && L[i * W + j + 1] >= L[(i + 1) * W + j]) j++;
    else { out += /^\s*$/.test(x[i]) ? esc(x[i]) : `<mark>${esc(x[i])}</mark>`; i++; }
  }
  return out;
}

// ---------- diff ----------
// The graph at a subgraph path (node ids from the root), or null when that workflow has no such subgraph.
function graphAt(doc, path) {
  if (!doc.workflow) return path.length ? null : buildAPI(doc.prompt);
  let g = doc.workflow;
  for (const id of path) {
    g = doc.defs.get(g.nodes?.find(n => String(n.id) === String(id))?.type);
    if (!g) return null;
  }
  return buildUI(doc, g, path);
}

const subSig = (doc, def) => JSON.stringify([
  (def.nodes || []).map(n => [n.id, n.type, n.mode || 0, n.widgets_values, doc.defs.has(n.type) ? subSig(doc, doc.defs.get(n.type)) : '']),
  normLinks(def.links).map(l => [l.o, l.os, l.t, l.ts])]);

// Marks on the nodes and links of `g` what differs from `o`, the same graph level of the other workflow.
// Nodes are matched by id, which two runs of one workflow keep; moves and resizes are not changes.
function diffGraph(g, o, doc, odoc) {
  for (const n of g.nodes) n.diff = null;
  for (const l of g.links) l.diff = false;
  if (!o) return;
  const here = new Map(g.nodes.map(n => [String(n.id), n])), there = new Map(o.nodes.map(n => [String(n.id), n]));
  for (const n of g.nodes) {
    const m = there.get(String(n.id));
    if (n.pseudo) continue;
    if (!m || m.type !== n.type) { n.diff = { only: true }; continue; }
    const w = new Set(n.widgets.flatMap((x, i) => x.linked || sameVal(x.value, m.widgets[i]?.value) ? [] : [i]));
    const mode = n.mode !== m.mode, sub = !!(n.sub && m.sub) && subSig(doc, n.sub.def) !== subSig(odoc, m.sub.def);
    if (w.size || mode || sub) n.diff = { other: m, w, mode, sub };
  }
  // A rewired input marks its node, whichever side holds the link.
  const key = l => `${l.o}:${l.os}>${l.t}:${l.ts}`, keysHere = new Set(g.links.map(key)), keysThere = new Set(o.links.map(key));
  const rewired = id => { const t = here.get(String(id)); if (t && !t.diff) t.diff = { other: there.get(String(id)), w: new Set() }; };
  for (const l of g.links) if (!keysThere.has(key(l))) { l.diff = true; rewired(l.t); }
  for (const l of o.links) if (!keysHere.has(key(l))) rewired(l.t);
}

function layout(n) {
  if (n.collapsed) { n.cw = n.title.length * 7.5 + (n.sub ? 70 : 48); n.bh = 0; return; }
  n.cw = n.w;
  const shown = n.widgets.filter(w => !w.linked);
  const top = 4 + Math.max(n.inputs.length, n.outputs.length) * SLOT_H + (shown.length ? 2 : 0);
  const need = shown.reduce((a, w) => a + (isText(w) ? 48 : structRows(w.value) ? 22 + structRows(w.value) * 17 : 21), 0) + (shown.length ? 6 : 4);
  n.wtop = top;
  n.bh = Math.max(n.h, top + Math.min(need, 70), shown.length ? 0 : top);
}

function linkPath({ o, t, l, ti, p }) {
  const x1 = o.x + o.cw, y1 = o.y + slotY(o, l.os), x2 = t.x, y2 = t.y + (ti < 0 ? -TITLE_H / 2 : slotY(t, ti));
  const dx = Math.max(40, Math.abs(x2 - x1) * .5);
  p.setAttribute('d', `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`);
}

function drawNode(n, parent) {
  const title = n.color || '#333', body = n.bgcolor || '#353535';
  const d = n.diff;
  const cls = 'node' + (n.mode === 2 ? ' muted' : n.mode === 4 ? ' bypassed' : '') + (isLight(title) ? ' lt' : '') + (isLight(body) ? ' lb' : '')
    + (d ? ' diff' + (d.only ? ' diff-only' : '') + (d.mode ? ' diff-mode' : '') + (d.sub ? ' diff-sub' : '') : '');
  const g = el('g', { class: cls, 'data-node': n.id, transform: `translate(${n.x},${n.y})` }, parent);
  n.el = g;
  const { cw: w, bh } = n;
  el('rect', { x: 0, y: -TITLE_H, width: w, height: TITLE_H + bh, rx: 6, fill: body, class: 'frame', stroke: '#111' }, g);
  el('path', { d: `M0,0 v${-TITLE_H + 6} a6,6 0 0 1 6,-6 h${w - 12} a6,6 0 0 1 6,6 v${TITLE_H - 6} z`, fill: title }, g);
  if (!n.pseudo) {
    const tg = el('text', { x: 7, y: -8, class: 'toggle' }, g);
    tg.textContent = n.collapsed ? '▸' : '▾';
    el('title', {}, tg).textContent = n.collapsed ? 'Expand' : 'Collapse';
  }
  const tt = el('text', { x: 22, y: -8, class: 'node-title' }, g);
  const maxChars = Math.max(4, Math.floor((w - (n.sub ? 58 : 36)) / 7));
  tt.textContent = n.title.length > maxChars ? n.title.slice(0, maxChars - 1) + '…' : n.title;
  el('title', {}, tt).textContent = n.title + (n.type !== n.title ? '\n' + n.type : '');
  if (n.sub) {
    const b = el('text', { x: w - 22, y: -8, class: 'badge' }, g);
    b.textContent = '⤵';
    el('title', {}, b).textContent = 'Open subgraph (double-click)';
  }
  if (n.mode === 4) el('rect', { x: 0, y: -TITLE_H, width: w, height: TITLE_H + bh, rx: 6, fill: '#f0f', 'fill-opacity': .18, 'pointer-events': 'none' }, g);
  if (n.collapsed) return;

  n.inputs.forEach((s, i) => {
    el('circle', { cx: 0, cy: slotY(n, i), r: 4.5, fill: typeColor(s.type), stroke: '#111' }, g);
    el('text', { x: 10, y: slotY(n, i) + 4, class: 'slot' }, g).textContent = s.label;
  });
  n.outputs.forEach((s, i) => {
    el('circle', { cx: w, cy: slotY(n, i), r: 4.5, fill: typeColor(s.type), stroke: '#111' }, g);
    el('text', { x: w - 10, y: slotY(n, i) + 4, class: 'slot', 'text-anchor': 'end' }, g).textContent = s.label;
  });
  const shown = n.widgets.filter(w => !w.linked);
  if (shown.length) {
    const fo = el('foreignObject', { x: 0, y: n.wtop, width: w, height: bh - n.wtop }, g);
    const div = document.createElement('div');
    div.className = 'body';
    div.innerHTML = shown.map(wd => {
      const i = n.widgets.indexOf(wd), v = fmt(wd.value), t = isText(wd), s = structRows(wd.value) > 0;
      const chg = !!d?.w?.has(i), o = d?.other?.widgets[i]?.value;
      const html = s ? structHTML(wd.value, o, chg) : chg && t && typeof o === 'string' ? wordDiffHTML(wd.value, o) : esc(v);
      return `<div class="w${s ? ' struct' : t ? ' txt' : ''}">${wd.name ? `<span class="k" title="${esc(wd.name)}">${esc(wd.name)}</span>` : ''}<span class="val${chg && !s ? ' chg' : ''}" data-w="${i}" title="${t || s ? 'Click to copy' : esc(v)}">${html}</span></div>`;
    }).join('');
    fo.appendChild(div);
  }
  el('title', {}, el('path', { d: `M${w},${bh} h-12 l12,-12 z`, class: 'resize' }, g)).textContent = 'Resize';
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}

// ---------- view ----------
// Builds the reader UI inside `container`. The host adds its own buttons to `tools` and forwards keys to `handleKey`.
function createView(container) {
  const root = document.createElement('div');
  root.className = 'wfr';
  root.innerHTML = `<div class="wfr-bar"><span class="wfr-tools"></span><span class="wfr-crumbs"></span>
    <input class="wfr-search" placeholder="Search… (Enter = next)"><span class="wfr-count"></span>
    <button data-act="changes" hidden title="Highlight the changes (C) · N / Shift+N: next / previous change"></button>
    <button data-act="fit" title="Fit view (F)">Fit</button><button data-act="expand" title="Expand all collapsed nodes">Expand all</button></div>
    <div class="wfr-main"><svg class="wfr-view" xmlns="${NS}"><g></g></svg><div class="wfr-panel"></div><div class="wfr-toast"></div></div>`;
  container.appendChild(root);
  const q = s => root.querySelector(s);
  const svg = q('.wfr-view'), world = q('.wfr-view > g'), panel = q('.wfr-panel'), crumbs = q('.wfr-crumbs'), search = q('.wfr-search'), count = q('.wfr-count');

  let doc = null;      // { workflow, prompt, defs, name }
  let stack = [];      // [{ title, graph, path, view }]
  let view = { x: 0, y: 0, k: 1 };
  let nodeById = new Map(), selected = null, matches = [], matchIdx = -1, drag = null, toastTimer;
  // A linked view shows the other workflow: both compare, and share camera, subgraph level and selection.
  let peer = null, following = false, changes = [], changeIdx = -1;
  const cur = () => stack[stack.length - 1];
  const pathKey = () => cur()?.path.join() ?? '';
  const level = id => cur().graph.nodes.find(n => String(n.id) === String(id));
  const viewW = () => svg.clientWidth - (panel.classList.contains('on') ? panel.offsetWidth : 0);

  function toast(msg) {
    const t = q('.wfr-toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), 1600);
  }
  async function copy(text) {
    await copyText(text);
    toast(`Copied (${text.length} chars)`);
  }

  function open(r, name) {
    doc = { ...r, name, defs: new Map((r.workflow?.definitions?.subgraphs || []).map(s => [s.id, s])) };
    stack = [{ title: name, graph: graphAt(doc, []), path: [] }];
    // A linked view opens at the subgraph level its peer shows.
    for (const id of peer?.sync.path() || []) {
      const n = level(id);
      if (!n?.sub) break;
      stack.push({ title: n.title, graph: buildUI(doc, n.sub.def, n.sub.path), path: n.sub.path });
    }
    closePanel();
    render();
    if (peer?.doc && peer.sync.path().join() === pathKey()) { view = { ...peer.sync.view() }; apply(); }
    else fit();
    peer?.sync.refresh();
    if (!peer) toast(r.workflow ? 'Workflow loaded' : 'API prompt loaded — automatic layout');
  }

  function enterSub(n, echo = true) {
    cur().view = { ...view };
    stack.push({ title: n.title, graph: buildUI(doc, n.sub.def, n.sub.path), path: n.sub.path });
    if (echo) peer?.sync.enter(n.sub.path);
    closePanel(); render(); fit();
  }
  function goTo(lv, echo = true) {
    if (lv < 0 || lv >= stack.length - 1) return;
    stack.length = lv + 1;
    if (echo) peer?.sync.goTo(lv);
    closePanel(); render();
    view = cur().view || view; apply();
  }

  function render() {
    const g = cur().graph;
    diffGraph(g, peer?.doc && graphAt(peer.doc, cur().path), doc, peer?.doc);
    changes = g.nodes.filter(n => n.diff).sort((a, b) => a.y - b.y || a.x - b.x);
    changeIdx = -1;
    const cb = q('[data-act="changes"]');
    cb.hidden = !peer;
    cb.textContent = changes.length ? `Changes (${changes.length})` : 'No changes';
    world.innerHTML = '';
    nodeById = new Map(g.nodes.map(n => [String(n.id), n]));
    g.nodes.forEach(layout);
    const gl = el('g', { class: 'groups' }, world), ll = el('g', {}, world), nl = el('g', {}, world);

    for (const gr of g.groups) {
      const [x, y, w, h] = gr.b, c = gr.color || '#3f789e', fs = gr.size || 24;
      el('rect', { x, y, width: w, height: h, rx: 6, fill: c, 'fill-opacity': .22, stroke: c, 'stroke-opacity': .6 }, gl);
      el('text', { x: x + 10, y: y + fs + 4, 'font-size': fs, class: 'group-title' }, gl).textContent = gr.title || '';
    }

    for (const n of g.nodes) n.linkEls = [];
    for (const l of g.links) {
      const o = nodeById.get(String(l.o)), t = nodeById.get(String(l.t));
      if (!o || !t) continue;
      const ti = t.inputs.findIndex(i => i.idx === l.ts);
      if (ti < 0 && !l.ue) continue;
      const k = { o, t, l, ti, p: el('path', { stroke: typeColor(l.type || o.outputs[l.os]?.type), class: 'link' + (l.ue ? ' ue' : '') + (l.diff ? ' diff' : '') }, ll) };
      linkPath(k);
      o.linkEls.push(k); t.linkEls.push(k);
    }

    for (const n of g.nodes) drawNode(n, nl);
    selected?.el.classList.add('sel');
    crumbs.innerHTML = stack.map((s, i) => i === stack.length - 1 ? `<span>${esc(s.title)}</span>` : `<a data-level="${i}">${esc(s.title)}</a>`).join(' › ');
    runSearch();
  }

  function redrawNode(n) {
    const old = n.el;
    layout(n);
    drawNode(n, old.parentNode);
    old.replaceWith(n.el);
    n.linkEls.forEach(linkPath);
    if (n === selected) n.el.classList.add('sel');
    if (matches.includes(n)) n.el.classList.add('match');
  }

  function apply() {
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
    if (peer && !following && peer.sync.path().join() === pathKey()) peer.sync.follow(view);
  }

  function fit() {
    const g = cur()?.graph;
    if (!g || !g.nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of g.nodes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y - TITLE_H); x1 = Math.max(x1, n.x + n.cw); y1 = Math.max(y1, n.y + n.bh); }
    for (const gr of g.groups) { const [x, y, w, h] = gr.b; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h); }
    const W = viewW(), H = svg.clientHeight;
    const k = Math.min(2, Math.max(0.03, Math.min(W / (x1 - x0 + 80), H / (y1 - y0 + 80))));
    view = { k, x: (W - (x1 - x0) * k) / 2 - x0 * k, y: (H - (y1 - y0) * k) / 2 - y0 * k };
    apply();
  }

  function focusNode(n) {
    const k = Math.max(view.k, 0.8);
    view = { k, x: viewW() / 2 - (n.x + n.cw / 2) * k, y: svg.clientHeight / 2 - (n.y + n.bh / 2 - TITLE_H / 2) * k };
    apply();
    flash(n);
  }
  function flash(n) {
    n.el.classList.add('flash');
    setTimeout(() => n.el.classList.remove('flash'), 900);
  }

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.min(4, Math.max(0.03, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = mx - (mx - view.x) * k / view.k;
    view.y = my - (my - view.y) * k / view.k;
    view.k = k;
    apply();
  }, { passive: false });

  // Dragging a node moves it, its corner handle resizes it, the background pans.
  // Capture starts only once the pointer moves, so clicks keep their real target.
  svg.addEventListener('pointerdown', e => {
    if (e.button > 1 || e.target.closest('.val')) return;
    const g = e.button === 0 && e.target.closest('[data-node]'), n = g && nodeById.get(g.dataset.node);
    const resize = !!n && !!e.target.closest('.resize');
    drag = { sx: e.clientX, sy: e.clientY, node: n, resize, moved: false, target: e.target,
      x: resize ? n.w : n ? n.x : view.x, y: resize ? n.bh : n ? n.y : view.y };
  });
  svg.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      svg.setPointerCapture(e.pointerId);
      if (drag.node) drag.node.el.parentNode.appendChild(drag.node.el);
      else svg.classList.add('panning');
    }
    const n = drag.node;
    if (drag.resize) {
      n.w = Math.max(MIN_W, drag.x + dx / view.k);
      n.h = Math.max(0, drag.y + dy / view.k);
      redrawNode(n);
    } else if (n) {
      n.x = drag.x + dx / view.k; n.y = drag.y + dy / view.k;
      n.el.setAttribute('transform', `translate(${n.x},${n.y})`);
      n.linkEls.forEach(linkPath);
    } else {
      view.x = drag.x + dx; view.y = drag.y + dy;
      apply();
    }
  });
  svg.addEventListener('pointerup', () => {
    if (drag && !drag.moved) {
      const t = drag.target, n = drag.node;
      if (t.closest('.toggle')) { n.collapsed = !n.collapsed; redrawNode(n); }
      else if (t.closest('.badge')) enterSub(n);
      else if (!drag.resize) n ? select(n) : (closePanel(), peer?.sync.select(null));
    }
    drag = null;
    svg.classList.remove('panning');
  });
  svg.addEventListener('dblclick', e => {
    const g = e.target.closest('[data-node]'), n = g && nodeById.get(g.dataset.node);
    if (n?.sub) enterSub(n);
  });
  svg.addEventListener('click', e => {
    const v = e.target.closest('.val');
    if (!v || getSelection().toString()) return;
    const n = nodeById.get(v.closest('[data-node]').dataset.node);
    copy(fmt(n.widgets[v.dataset.w].value));
    select(n);
  });
  svg.addEventListener('mouseover', e => {
    if (drag?.moved) return;
    const g = e.target.closest('[data-node]'), n = g && nodeById.get(g.dataset.node);
    svg.classList.toggle('dim', !!n?.linkEls?.length);
    world.querySelectorAll('.link.hl').forEach(p => p.classList.remove('hl'));
    n?.linkEls?.forEach(k => k.p.classList.add('hl'));
  });

  function select(n, echo = true) {
    selected?.el?.classList.remove('sel');
    selected = n;
    n.el.classList.add('sel');
    if (echo) peer?.sync.select(n.id);
    const g = cur().graph;
    const linkIn = i => g.links.find(l => String(l.t) === String(n.id) && l.ts === i.idx && !l.ue);
    const ref = id => { const m = nodeById.get(String(id)); return m ? `<a data-goto="${esc(m.id)}">${esc(m.title)}</a>` : esc(id); };
    const modes = { 2: ' · muted', 4: ' · bypass' };
    let h = `<button class="close" data-act="close">✕</button><h2>${esc(n.title)}</h2>
      <div class="meta">${esc(n.type)} · #${esc(n.id)}${modes[n.mode] || ''}${n.diff?.only ? ' · only in this workflow' : ''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${n.sub ? '<button data-act="enter">Open subgraph</button>' : ''}${n.raw ? '<button data-act="json">Copy node JSON</button>' : ''}</div>`;
    if (n.inputs.length) h += '<h3>Inputs</h3>' + n.inputs.map(i => {
      const l = linkIn(i);
      return `<div class="row"><span class="k">${esc(i.label)}</span><span>${l ? '← ' + ref(l.o) : '<i style="color:#666">not connected</i>'}</span></div>`;
    }).join('');
    if (n.outputs.length) h += '<h3>Outputs</h3>' + n.outputs.map(o => {
      const ts = g.links.filter(l => String(l.o) === String(n.id) && l.os === o.idx);
      return `<div class="row"><span class="k">${esc(o.label)}</span><span>${ts.length ? '→ ' + [...new Set(ts.map(l => l.t))].map(ref).join(', ') : '<i style="color:#666">—</i>'}</span></div>`;
    }).join('');
    if (n.widgets.length) h += '<h3>Values</h3>' + n.widgets.map((w, i) => {
      const chg = !!n.diff?.w?.has(i), o = n.diff?.other?.widgets[i]?.value;
      const text = typeof w.value === 'object' && w.value ? JSON.stringify(w.value, null, 2) : fmt(w.value);
      return `<div class="wv${chg ? ' chg' : ''}"><div class="hd"><span>${esc(w.name || '(unnamed)')}${w.linked ? ' · linked' : ''}${chg ? ' · changed' : ''}</span><button data-copy="${i}">Copy</button></div><pre>${chg && typeof w.value === 'string' && typeof o === 'string' ? wordDiffHTML(w.value, o) : esc(text)}</pre></div>`;
    }).join('');
    panel.innerHTML = h;
    panel.classList.add('on');
  }
  function closePanel() {
    selected?.el?.classList.remove('sel');
    selected = null;
    panel.classList.remove('on');
  }
  panel.addEventListener('click', e => {
    const t = e.target.closest('[data-act],[data-copy],[data-goto]');
    if (!t) return;
    if (t.dataset.copy != null) copy(fmt(selected.widgets[t.dataset.copy].value));
    else if (t.dataset.goto != null) { const m = nodeById.get(t.dataset.goto); select(m); focusNode(m); }
    else if (t.dataset.act === 'close') closePanel();
    else if (t.dataset.act === 'enter') enterSub(selected);
    else if (t.dataset.act === 'json') copy(JSON.stringify(selected.raw, null, 2));
  });

  function runSearch() {
    const s = search.value.trim().toLowerCase();
    world.querySelectorAll('.node.match').forEach(e => e.classList.remove('match'));
    matches = !s || !stack.length ? [] : cur().graph.nodes.filter(n =>
      [n.title, n.type, n.id, ...n.widgets.map(w => fmt(w.value))].some(v => String(v).toLowerCase().includes(s)));
    matches.forEach(n => n.el.classList.add('match'));
    matchIdx = -1;
    count.textContent = s ? `${matches.length} found` : '';
  }
  search.addEventListener('input', runSearch);
  search.addEventListener('keydown', e => {
    if (e.key === 'Escape') search.blur();
    if (e.key !== 'Enter' || !matches.length) return;
    matchIdx = (matchIdx + (e.shiftKey ? -1 : 1) + matches.length) % matches.length;
    count.textContent = `${matchIdx + 1}/${matches.length}`;
    focusNode(matches[matchIdx]);
    select(matches[matchIdx]);
  });

  root.querySelector('.wfr-bar').addEventListener('click', e => {
    const a = e.target.closest('[data-level],[data-act]');
    if (!a) return;
    if (a.dataset.level != null) goTo(+a.dataset.level);
    else if (a.dataset.act === 'fit') fit();
    else if (a.dataset.act === 'changes') toggleChanges();
    else if (a.dataset.act === 'expand' && stack.length) { cur().graph.nodes.forEach(n => n.collapsed = false); render(); }
  });

  // Keyboard shortcuts of the reader; returns true when the key was used.
  function handleKey(e) {
    if (!doc || e.target.closest?.('input, textarea')) return false;
    if (e.key === '/' || (e.key === 'f' && e.ctrlKey)) search.focus();
    else if (e.key === 'f' || e.key === 'F') fit();
    else if (peer && (e.key === 'c' || e.key === 'C')) toggleChanges();
    else if (peer && (e.key === 'n' || e.key === 'N')) nextChange(e.shiftKey ? -1 : 1);
    else if (e.key === 'Escape' && panel.classList.contains('on')) closePanel();
    else if ((e.key === 'Escape' || e.key === 'Backspace') && stack.length > 1) goTo(stack.length - 2);
    else return false;
    e.preventDefault();
    return true;
  }

  // Dims what did not change, so the changes stand out.
  function toggleChanges() {
    peer?.sync.highlight(root.classList.toggle('changes'));
  }
  function nextChange(dir) {
    if (!changes.length) return toast('No changes at this level');
    changeIdx = (changeIdx + dir + changes.length) % changes.length;
    const n = changes[changeIdx];
    focusNode(n);
    select(n);
    toast(`Change ${changeIdx + 1}/${changes.length}`);
  }

  // Called by the peer view only.
  const sync = {
    get peer() { return peer; },
    setPeer(p) { peer = p; root.classList.remove('changes'); if (doc) render(); },
    path: () => cur()?.path ?? [],
    view: () => view,
    follow(v) { following = true; view = { ...v }; apply(); following = false; },
    enter(path) {
      const n = pathKey() === path.slice(0, -1).join() && level(path[path.length - 1]);
      if (n?.sub) enterSub(n, false);
    },
    goTo: lv => goTo(lv, false),
    select(id) {
      const n = id != null && nodeById.get(String(id));
      if (n) { select(n, false); flash(n); } else closePanel();
    },
    highlight: on => root.classList.toggle('changes', on),
    refresh() { if (doc) render(); },
  };

  return { root, tools: q('.wfr-tools'), open, fit, toast, copy, handleKey, sync, get doc() { return doc; } };
}

// Links two views to compare their workflows; link(a, null) unlinks a.
function link(a, b) {
  const old = a.sync.peer;
  if (old === b) return;
  old?.sync.setPeer(null);
  a.sync.setPeer(b);
  b?.sync.setPeer(a);
}

window.WorkflowReader = { extract, fromText, createView, link };
})();
