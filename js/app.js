const COLORS = [
  { id: 'red', label: 'Red', css: 'red', text: 'red' },
  { id: 'orange', label: 'Orange', css: 'darkorange', text: 'orange' },
  { id: 'yellow', label: 'Yellow', css: 'gold', text: 'gold' },
  { id: 'green', label: 'Green', css: 'green', text: 'green' },
  { id: 'blue', label: 'Blue', css: 'blue', text: 'blue' },
  { id: 'purple', label: 'Purple', css: 'purple', text: 'purple' },
];
const COLOR_MAP = Object.fromEntries(COLORS.map(c => [c.id, c]));
const UNLOCKS = { bronze: 7, silver: 17, gold: 27 };
const STORAGE_KEY = 'online_dice_color_state_v1';
const CTRL_KEY = 'online_dice_ctrl_v1';

const $ = id => document.getElementById(id);
const randInt = max => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % max;
};
const genId = () => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 10 }, () => chars[randInt(chars.length)]).join('');
};

let rollTimer = null;
let successTimer = null;
function playAudio(id) {
  const el = $(id);
  if (!el) return;
  el.currentTime = 0;
  el.play().catch(() => {});
}
function playRollSound() {
  playAudio('roll-sound');
  clearTimeout(successTimer);
  successTimer = setTimeout(() => playAudio('success-sound'), 450);
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      gameId: raw.gameId || genId(),
      count: Number.isInteger(raw.count) ? Math.min(100, Math.max(1, raw.count)) : 1,
      type: raw.type || 'color-dice',
      theme: raw.theme || 'blue',
      score: Number.isInteger(raw.score) ? raw.score : 0,
      totalRolls: Number.isInteger(raw.totalRolls) ? raw.totalRolls : 0,
      history: Array.isArray(raw.history) ? raw.history.slice(0, 20) : [],
      blurMode: Boolean(raw.blurMode),
      hideHistory: Boolean(raw.hideHistory),
      hideStreamers: Boolean(raw.hideStreamers),
    };
  } catch {
    return { gameId: genId(), count: 1, type: 'color-dice', theme: 'blue', score: 0, totalRolls: 0, history: [], blurMode: false, hideHistory: false, hideStreamers: false };
  }
}
const state = loadState();
const saveState = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(state));

const ctrl = {
  queue: [],
  lock: false,
  allowed: COLORS.map(c => c.id),
  tapEnabled: false,
  tapExclusive: false,
  tapMap: { 1: 'red', 2: 'blue', 3: 'yellow', 4: 'green', 5: 'orange', 6: 'purple' },
};
let tapCount = 0;
let tapResetTimer = null;
let lastCmdSeq = 0;
const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('cds_ctrl') : null;

function applyCtrl(next) {
  if (!next || typeof next !== 'object') return;
  if (Array.isArray(next.queue)) ctrl.queue = next.queue.filter(c => COLOR_MAP[c]);
  if (typeof next.lock === 'boolean') ctrl.lock = next.lock;
  if (Array.isArray(next.allowed) && next.allowed.length) {
    const valid = next.allowed.filter(c => COLOR_MAP[c]);
    if (valid.length) ctrl.allowed = valid;
  }
  if (typeof next.tapEnabled === 'boolean') ctrl.tapEnabled = next.tapEnabled;
  if (typeof next.tapExclusive === 'boolean') ctrl.tapExclusive = next.tapExclusive;
  if (next.tapMap && typeof next.tapMap === 'object') ctrl.tapMap = { ...ctrl.tapMap, ...next.tapMap };
  localStorage.setItem(CTRL_KEY, JSON.stringify(ctrl));
  if (next.cmd && next.cmd.seq && next.cmd.seq !== lastCmdSeq) {
    lastCmdSeq = next.cmd.seq;
    if (next.cmd.type === 'roll') doRoll();
    if (next.cmd.type === 'score') { state.score += Number(next.cmd.delta || 0); saveState(); renderScore(); }
    if (next.cmd.type === 'reset') { state.history = []; state.totalRolls = 0; state.score = 0; saveState(); renderScore(); renderStreak(); renderHistoryAndStats(); updateThemeLocks(); }
  }
}

function loadLocalCtrl() {
  try {
    const raw = JSON.parse(localStorage.getItem(CTRL_KEY) || 'null');
    if (raw) applyCtrl(raw);
  } catch {}
}

function dieIconHtml(item, rolling = false) {
  const c = rolling ? '#e4e4e7' : item.kind === 'color' ? COLOR_MAP[item.v].css : 'var(--accent)';
  const cls = item.kind === 'color' ? 'df-solid-small-dot-d6-1' : `df-${item.kind}-${item.v}`;
  return `<i class="${cls}" style="color:${c}!important;"></i>`;
}

function renderDie(item, cls = 'size-100', shake = false, rolling = false) {
  const blurCls = !rolling && state.blurMode ? (cls === 'size-100' ? ' blurred' : ' blurred2') : '';
  return `<div class="dice-wrapper ${cls} rounded-dice${shake ? ' shake' : ''}${rolling ? ' rolling' : ''}${blurCls}" data-blur="${cls === 'size-100' ? 'blurred' : 'blurred2'}">${dieIconHtml(item, rolling)}</div>`;
}

function pickColorPool() {
  if (ctrl.tapEnabled && ctrl.tapExclusive) {
    const active = Object.values(ctrl.tapMap).filter(c => COLOR_MAP[c] && ctrl.allowed.includes(c));
    if (active.length) return active;
  }
  return ctrl.allowed.length ? ctrl.allowed : COLORS.map(c => c.id);
}

function rollValues() {
  const n = state.count;
  const t = state.type;
  if (t === 'color-dice' || t === 'perya-color-game') {
    let forced = null;
    let consumedQueue = false;
    if (ctrl.tapEnabled && tapCount > 0) {
      const mapped = ctrl.tapMap[String(Math.min(tapCount, 6))];
      if (COLOR_MAP[mapped]) forced = mapped;
      tapCount = 0;
    }
    if (!forced && ctrl.queue.length) {
      forced = ctrl.queue[0];
      consumedQueue = true;
      if (!ctrl.lock) ctrl.queue.shift();
      localStorage.setItem(CTRL_KEY, JSON.stringify(ctrl));
      bc?.postMessage({ type: 'ctrl', ctrl });
    }
    const pool = pickColorPool();
    const dice = forced
      ? Array.from({ length: n }, (_, i) => ({ kind: 'color', v: i === 0 || n === 1 || ctrl.lock ? forced : pool[randInt(pool.length)] }))
      : Array.from({ length: n }, () => ({ kind: 'color', v: pool[randInt(pool.length)] }));
    return { dice, consumedQueue };
  }
  const sides = Number(t.slice(1));
  return { dice: Array.from({ length: n }, () => ({ kind: t, v: randInt(sides) + 1 })), consumedQueue: false };
}

function applyTheme(theme) {
  document.body.dataset.theme = theme;
  const opt = $('theme-select').querySelector(`option[value="${theme}"]`);
  if (opt && opt.disabled) document.body.dataset.theme = 'blue';
}

function updateThemeLocks() {
  for (const [t, req] of Object.entries(UNLOCKS)) {
    const opt = $('theme-select').querySelector(`option[value="${t}"]`);
    if (!opt) continue;
    const rem = Math.max(0, req - state.totalRolls);
    opt.disabled = rem > 0;
    const name = t[0].toUpperCase() + t.slice(1);
    opt.textContent = rem > 0 ? `${name} (unlock in ${rem} rolls)` : name;
  }
}

function renderScore() {
  $('count').textContent = state.score > 0 ? `+${state.score}` : String(state.score);
}

function renderStreak() {
  const n = state.totalRolls;
  const tag = n >= 20 ? ' ♾️🎲 (Infinity dice)' : n >= 5 ? ' 🔥🎲 (Fire dice)' : '';
  $('game-roll-streak').innerHTML = `Roll Streak: <span>${n}${tag}</span>`;
}

function renderHistoryAndStats() {
  const counts = Object.fromEntries(COLORS.map(c => [c.id, 0]));
  const longest = Object.fromEntries(COLORS.map(c => [c.id, 0]));
  const cur = Object.fromEntries(COLORS.map(c => [c.id, 0]));
  for (let i = state.history.length - 1; i >= 0; i--) {
    const seen = new Set();
    for (const d of state.history[i].dice) {
      if (d.kind !== 'color') continue;
      counts[d.v]++;
      seen.add(d.v);
    }
    for (const c of COLORS) {
      cur[c.id] = seen.has(c.id) ? cur[c.id] + 1 : 0;
      if (cur[c.id] > longest[c.id]) longest[c.id] = cur[c.id];
    }
  }
  const sorted = [...COLORS].sort((a, b) => counts[b.id] - counts[a.id]);
  const topCount = counts[sorted[0].id];
  const badges = sorted.map((c, idx) =>
    `<span class="stats-badge noselect" style="color:${c.text}!important;"><span class="dice-wrapper dice-badge-icon rounded-dice">${dieIconHtml({ kind: 'color', v: c.id })}</span>x${counts[c.id]}${idx === 0 && topCount > 0 ? ' 🏆' : ''}</span>`
  ).join('');
  const bestColor = [...COLORS].sort((a, b) => longest[b.id] - longest[a.id])[0];
  $('stats-badges').innerHTML = badges;
  $('streak-badge').innerHTML = longest[bestColor.id] > 0
    ? `<span class="stats-badge noselect" style="color:${bestColor.text}!important;"><span class="dice-wrapper dice-badge-icon rounded-dice">${dieIconHtml({ kind: 'color', v: bestColor.id })}</span>x${longest[bestColor.id]} 🔥</span>`
    : '<span style="font-family:Arial,sans-serif;font-size:13px;">No color streak yet</span>';

  if (!state.history.length) {
    $('history-list').innerHTML = '<p style="font-family:Arial,sans-serif;text-align:center;margin:8px 0;">No rolls yet. Click Go Again to roll!</p>';
    return;
  }
  $('history-list').innerHTML = state.history.map((entry, idx) => {
    const label = idx === 0 ? '<div style="padding-left:10px;">This roll:</div>' : idx === 1 ? '<div style="padding-left:10px;">Previous rolls:</div>' : '';
    return `<div class="roll-row">${label}<div class="roll-idx">${idx + 1}.</div>${entry.dice.map(d => renderDie(d, 'dice-mini')).join('')}</div>`;
  }).join('');
}

function applyBlurUI() {
  const on = state.blurMode;
  $('blurToggle').checked = on;
  ['num-select', 'type-select', 'theme-select'].forEach(id => $(id).classList.toggle('blurred', on));
  document.querySelectorAll('.title').forEach(el => el.classList.toggle('blurred', on));
  $('sub-title2').innerHTML = on ? '&nbsp;' : 'Roll Color Dice';
  document.querySelectorAll('[data-blur]').forEach(el => el.classList.toggle(el.dataset.blur, on));
}

function ensureRollOverlay() {
  let ov = $('roll-overlay');
  if (ov) return ov;
  ov = document.createElement('div');
  ov.id = 'roll-overlay';
  ov.innerHTML = '<div class="roll-title">LET\'S ROLL!</div><div class="roll-dice"></div>';
  document.body.appendChild(ov);
  return ov;
}

function doRoll(shake = true) {
  clearTimeout(rollTimer);
  const { dice, consumedQueue } = rollValues();
  state.totalRolls += 1;
  const entry = { id: genId(), time: new Date().toLocaleTimeString(), dice };
  state.history.unshift(entry);
  if (state.history.length > 20) state.history.length = 20;
  saveState();
  const ov = ensureRollOverlay();
  const reveal = () => {
    ov.classList.remove('show');
    $('dice-stage').innerHTML = dice.map(d => renderDie(d, 'size-100')).join('');
    updateThemeLocks();
    renderStreak();
    renderHistoryAndStats();
    applyBlurUI();
  };
  if (shake) {
    ov.querySelector('.roll-dice').innerHTML = dice.map(d => renderDie(d, 'size-100', false, true)).join('');
    ov.classList.add('show');
    playRollSound();
    rollTimer = setTimeout(reveal, 450);
  } else {
    reveal();
  }
  fetch('/api/ctrl/consume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ consumedQueue, lastRoll: entry }),
  }).catch(() => {});
}

function bindReveal(container) {
  const toggle = (e, add) => {
    const w = e.target.closest('[data-blur]');
    if (w && state.blurMode) w.classList.toggle(w.dataset.blur, add);
  };
  container.addEventListener('mouseover', e => toggle(e, false));
  container.addEventListener('mouseout', e => toggle(e, true));
  container.addEventListener('touchstart', e => toggle(e, false), { passive: true });
  container.addEventListener('touchend', e => toggle(e, true));
}

function registerSecretTap() {
  if (!ctrl.tapEnabled) return;
  tapCount = Math.min(6, tapCount + 1);
  clearTimeout(tapResetTimer);
  tapResetTimer = setTimeout(() => { tapCount = 0; }, 4000);
}

function connectSync() {
  loadLocalCtrl();
  if (bc) bc.onmessage = e => { if (e.data?.type === 'ctrl') applyCtrl(e.data.ctrl); };
  window.addEventListener('storage', e => { if (e.key === CTRL_KEY) loadLocalCtrl(); });
  try {
    const es = new EventSource('/api/ctrl/stream');
    es.onmessage = e => { try { applyCtrl(JSON.parse(e.data)); } catch {} };
  } catch {}
}

function init() {
  connectSync();
  const ns = $('num-select');
  ns.innerHTML = Array.from({ length: 100 }, (_, i) => `<option value="${i + 1}">${i + 1} ${i === 0 ? 'die' : 'dice'}</option>`).join('');
  ns.value = String(state.count);
  $('type-select').value = state.type;
  updateThemeLocks();
  $('theme-select').value = state.theme;
  applyTheme(state.theme);
  $('gameidcodetext').textContent = state.gameId;
  renderScore();
  renderStreak();
  $('online-count').textContent = String(580 + randInt(140));

  if (state.history.length) {
    $('dice-stage').innerHTML = state.history[0].dice.map(d => renderDie(d, 'size-100')).join('');
    renderHistoryAndStats();
  } else {
    doRoll(false);
  }
  applyBlurUI();

  if (state.hideHistory) { $('history').style.display = 'none'; $('show-history').style.display = 'block'; }
  if (state.hideStreamers) { $('streamer-widget-mobile').style.display = 'none'; $('show-streamers').style.display = 'block'; }

  ns.addEventListener('change', () => { state.count = Number(ns.value); doRoll(); });
  $('type-select').addEventListener('change', e => { state.type = e.target.value; doRoll(); });
  $('theme-select').addEventListener('change', e => { state.theme = e.target.value; applyTheme(state.theme); saveState(); });
  $('roll-button').addEventListener('click', e => { e.preventDefault(); doRoll(); });
  $('close-top-ad')?.addEventListener('click', () => { $('fixed-ad-top').style.display = 'none'; });

  document.addEventListener('keydown', e => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (ctrl.tapEnabled && e.key >= '1' && e.key <= '6') { tapCount = Number(e.key); return; }
    if (e.code === 'Space') { e.preventDefault(); doRoll(); }
  });

  $('game-roll-streak').addEventListener('click', registerSecretTap);
  $('dice-stage').addEventListener('click', registerSecretTap);

  [[-1, 'minus-btn'], [-10, 'minus-btn-10'], [1, 'plus-btn'], [10, 'plus-btn-10']].forEach(([delta, id]) => {
    $(id).addEventListener('click', () => { state.score += delta; saveState(); renderScore(); });
  });

  $('blurToggle').addEventListener('change', e => { state.blurMode = e.target.checked; saveState(); applyBlurUI(); });
  $('hide-history').addEventListener('click', () => { state.hideHistory = true; saveState(); $('history').style.display = 'none'; $('show-history').style.display = 'block'; });
  $('show-history').addEventListener('click', () => { state.hideHistory = false; saveState(); $('history').style.display = 'block'; $('show-history').style.display = 'none'; });
  $('hide-streamers').addEventListener('click', () => { state.hideStreamers = true; saveState(); $('streamer-widget-mobile').style.display = 'none'; $('show-streamers').style.display = 'block'; });
  $('show-streamers').addEventListener('click', () => { state.hideStreamers = false; saveState(); $('streamer-widget-mobile').style.display = 'block'; $('show-streamers').style.display = 'none'; });

  $('gameidcodetext').addEventListener('click', () => navigator.clipboard?.writeText(state.gameId).catch(() => {}));
  $('verify-link').addEventListener('click', e => {
    e.preventDefault();
    $('modal-title').textContent = `Verify History · ID ${state.gameId}`;
    $('modal-body').innerHTML = state.history.map((r, i) => `<div><strong>#${i + 1}</strong> (${r.time}): ${r.dice.map(d => d.v).join(', ')}</div>`).join('') || 'No rolls yet.';
    $('info-modal').showModal();
  });
  $('chance-link').addEventListener('click', e => {
    e.preventDefault();
    $('modal-title').textContent = 'Chances of Winning';
    const sides = state.type === 'color-dice' || state.type === 'perya-color-game' ? 6 : Number(state.type.slice(1));
    const single = (100 / sides).toFixed(2);
    const anyMatch = ((1 - Math.pow((sides - 1) / sides, state.count)) * 100).toFixed(2);
    $('modal-body').innerHTML = `<p>Dice type: <strong>${state.type}</strong> (${sides} sides), Count: <strong>${state.count}</strong>.</p><p>Exact single die chance: <strong>${single}%</strong>.</p><p>Chance at least 1 die matches a chosen outcome: <strong>${anyMatch}%</strong>.</p>`;
    $('info-modal').showModal();
  });
  $('modal-close').addEventListener('click', () => $('info-modal').close());

  bindReveal($('dice-stage'));
  bindReveal($('history'));
}

init();
