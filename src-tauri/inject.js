// Injected into every top-level page of the app window (before page scripts run).
(() => {
  'use strict';
  if (window.top !== window || window.__ytml) return;
  const isYTM = location.hostname === 'music.youtube.com';
  const invoke = (c, a) => {
    try { return window.__TAURI_INTERNALS__.invoke(c, a || {}); }
    catch (e) { return Promise.reject(e); }
  };
  const S = { bg: false, settings: { close_to_tray: true, theme: 'system' } };
  const $ = (s, r) => (r || document).querySelector(s);

  /* ---------- background mode: no animations, no rendering, audio only ---------- */
  const bgStyle = document.createElement('style');
  bgStyle.textContent =
    '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}' +
    'ytmusic-app-layout{content-visibility:hidden!important}';
  function setBg(on) {
    if (on === S.bg) return;
    S.bg = on;
    if (on) document.documentElement.appendChild(bgStyle); else bgStyle.remove();
  }
  window.__ytml = { bg: setBg };
  document.addEventListener('visibilitychange', () => setBg(document.hidden));

  /* ---------- window layout: reserve 32px for the custom titlebar ---------- */
  const layout = document.createElement('style');
  layout.textContent =
    'html{margin-top:32px!important;height:calc(100vh - 32px)!important;overflow:hidden!important;transform:translateZ(0)}' +
    'body{height:100%!important;overflow:auto!important}' +
    (isYTM ? 'ytmusic-mealbar-promo-renderer{display:none!important}' : '');
  document.documentElement.appendChild(layout);

  /* ---------- ad blocking (YouTube Music only) ---------- */
  if (isYTM) {
    const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
    const strip = o => {
      if (o && typeof o === 'object') for (const k of AD_KEYS) if (k in o) delete o[k];
      return o;
    };
    const _parse = JSON.parse;
    JSON.parse = function (t, r) { return strip(_parse.call(this, t, r)); };
    const _json = Response.prototype.json;
    Response.prototype.json = function () { return _json.call(this).then(strip); };
    let _ipr;
    try {
      Object.defineProperty(window, 'ytInitialPlayerResponse', {
        configurable: true, get: () => _ipr, set: v => { _ipr = strip(v); }
      });
    } catch (_) {}
    // Fallback: if an ad still starts, jump to its end / press skip.
    setInterval(() => {
      const ad = $('.ad-showing, .ad-interrupting, ytmusic-player[ad-showing]');
      if (!ad) return;
      const v = $('video');
      if (v && isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
      const b = $('.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern');
      if (b) b.click();
    }, 1000);
  }

  /* ---------- SponsorBlock + Return YouTube Dislike (per video id) ---------- */
  const vid = () => new URLSearchParams(location.search).get('v');
  let curId = null, segs = [], skipped = new Set(), dislikes = null;
  const SB_CATS = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'music_offtopic'];

  async function loadSegments(id) {
    try {
      const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
      const prefix = [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 4);
      const url = 'https://sponsor.ajay.app/api/skipSegments/' + prefix +
        '?categories=' + encodeURIComponent(JSON.stringify(SB_CATS)) +
        '&actionTypes=' + encodeURIComponent('["skip"]');
      const r = await fetch(url);
      if (!r.ok) return [];
      const m = (await r.json()).find(x => x.videoID === id);
      return m ? m.segments.map(s => ({ s: s.segment[0], e: s.segment[1] })) : [];
    } catch (_) { return []; }
  }
  async function loadDislikes(id) {
    try {
      const r = await fetch('https://returnyoutubedislikeapi.com/votes?videoId=' + id);
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j.dislikes === 'number' ? j.dislikes : null;
    } catch (_) { return null; }
  }
  function paintDislikes() {
    const btn = $('ytmusic-player-bar ytmusic-like-button-renderer #button-shape-dislike');
    if (!btn) return;
    let el = $('.ytml-dislikes', btn.parentElement);
    if (dislikes === null) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('span');
      el.className = 'ytml-dislikes';
      el.style.cssText = 'font:12px Roboto,sans-serif;opacity:.8;margin:0 6px;align-self:center';
      btn.after(el);
    }
    el.textContent = new Intl.NumberFormat('en', { notation: 'compact' }).format(dislikes);
  }
  if (isYTM) {
    document.addEventListener('timeupdate', e => {
      if (!segs.length || !(e.target instanceof HTMLVideoElement)) return;
      const t = e.target.currentTime;
      for (const g of segs) {
        if (t >= g.s && t < g.e - 0.3 && !skipped.has(g.s)) {
          skipped.add(g.s);
          e.target.currentTime = g.e;
          break;
        }
      }
    }, true);
    setInterval(async () => {
      const id = vid();
      if (id !== curId) {
        curId = id; segs = []; skipped = new Set(); dislikes = null;
        if (id) {
          const mine = id;
          const [sg, dl] = await Promise.all([loadSegments(id), loadDislikes(id)]);
          if (curId === mine) { segs = sg; dislikes = dl; }
        }
      }
      if (!S.bg) paintDislikes();
    }, 1000);
  }

  /* ---------- WebNowPlaying (Rainmeter) ---------- */
  // This app acts as a WNP "extension": it connects OUT to the adapter (Rainmeter plugin) on :8974.
  const bar = () => $('ytmusic-player-bar');
  const click = sel => { const b = $(sel, bar() || document); if (b) b.click(); };
  const likeBtn = k => bar() && $('ytmusic-like-button-renderer #button-shape-' + k + ' button', bar());
  const fmt = sec => {
    sec = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m < 60 ? m + ':' + String(s).padStart(2, '0')
      : Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  };
  function wnpInfo() {
    const v = $('video'), md = navigator.mediaSession && navigator.mediaSession.metadata;
    if (!v || !md || !md.title) return null;
    const art = md.artwork && md.artwork.length ? md.artwork[md.artwork.length - 1].src : '';
    const lr = bar() && $('ytmusic-like-button-renderer', bar());
    let ls = lr ? lr.getAttribute('like-status') : null;
    if (!ls) {
      const l = likeBtn('like'), d = likeBtn('dislike');
      ls = l && l.getAttribute('aria-pressed') === 'true' ? 'LIKE'
         : d && d.getAttribute('aria-pressed') === 'true' ? 'DISLIKE' : 'INDIFFERENT';
    }
    const rm = (bar() && bar().getAttribute('repeat-mode_')) || 'NONE';
    return {
      player: 'YouTube Music',
      state: v.paused ? 'PAUSED' : 'PLAYING',
      title: md.title, artist: md.artist || '', album: md.album || '', cover: art,
      duration: fmt(v.duration), position: fmt(v.currentTime),
      volume: Math.round(v.volume * 100),
      rating: ls === 'LIKE' ? 5 : ls === 'DISLIKE' ? 1 : 0,
      repeat: rm === 'ONE' ? 'ONE' : rm === 'ALL' ? 'ALL' : 'NONE',
      shuffle: false // TODO: YTM exposes no stable shuffle attribute; verify selector before relying on it
    };
  }
  const W = { ws: null, rev: null, cache: new Map(), iv: null, delay: 2000, t: null };
  function wnpSend() {
    if (!W.ws || W.ws.readyState !== 1 || !W.rev) return;
    const info = wnpInfo(), legacy = W.rev === 'legacy';
    if (!info) {
      if (W.cache.get('state') !== 'STOPPED') {
        W.cache.set('state', 'STOPPED');
        W.ws.send(legacy ? 'STATE:0' : 'STATE STOPPED');
      }
      return;
    }
    for (const k of Object.keys(info)) {
      let v = info[k];
      if (W.cache.get(k) === v) continue;
      W.cache.set(k, v);
      if (legacy) {
        if (k === 'state') v = v === 'PLAYING' ? 1 : v === 'PAUSED' ? 2 : 0;
        else if (k === 'repeat') v = v === 'ALL' ? 2 : v === 'ONE' ? 1 : 0;
        else if (k === 'shuffle') v = v ? 1 : 0;
        W.ws.send(k.toUpperCase() + ':' + v);
      } else W.ws.send(k.toUpperCase() + ' ' + v);
    }
  }
  const CMD_ALIAS = { PLAYPAUSE: 'TOGGLE_PLAYING', SETPOSITION: 'SET_POSITION', SETVOLUME: 'SET_VOLUME',
    REPEAT: 'TOGGLE_REPEAT', SHUFFLE: 'TOGGLE_SHUFFLE', TOGGLETHUMBSUP: 'TOGGLE_THUMBS_UP',
    TOGGLETHUMBSDOWN: 'TOGGLE_THUMBS_DOWN', RATING: 'SET_RATING' };
  function wnpCmd(msg) {
    const sp = msg.indexOf(' ');
    let type = (sp < 0 ? msg : msg.slice(0, sp)).toUpperCase();
    const data = sp < 0 ? '' : msg.slice(sp + 1);
    type = CMD_ALIAS[type] || type;
    const v = $('video');
    switch (type) {
      case 'TOGGLE_PLAYING': click('.play-pause-button'); break;
      case 'NEXT': click('.next-button'); break;
      case 'PREVIOUS': click('.previous-button'); break;
      case 'TOGGLE_REPEAT': click('.repeat'); break;
      case 'TOGGLE_SHUFFLE': click('.shuffle'); break;
      case 'TOGGLE_THUMBS_UP': { const b = likeBtn('like'); if (b) b.click(); break; }
      case 'TOGGLE_THUMBS_DOWN': { const b = likeBtn('dislike'); if (b) b.click(); break; }
      case 'SET_RATING': {
        const r = parseInt(data, 10), cur = W.cache.get('rating') || 0;
        if (r >= 3 && cur !== 5) { const b = likeBtn('like'); if (b) b.click(); }
        else if (r > 0 && r < 3 && cur !== 1) { const b = likeBtn('dislike'); if (b) b.click(); }
        break;
      }
      case 'SET_VOLUME': if (v) v.volume = Math.min(1, Math.max(0, parseInt(data, 10) / 100)); break;
      case 'SET_POSITION': {
        const m = data.match(/(\d+(?:[.,]\d+)?)/);
        if (v && m) v.currentTime = parseFloat(m[1].replace(',', '.'));
        break;
      }
    }
  }
  function wnpStop() { clearInterval(W.iv); W.iv = null; W.cache = new Map(); W.rev = null; }
  function wnpRetry() {
    wnpStop();
    clearTimeout(W.t);
    W.t = setTimeout(wnpConnect, W.delay);
    W.delay = Math.min(W.delay * 2, 30000); // back off: cheap when Rainmeter isn't running
  }
  function wnpConnect() {
    let ws;
    try { ws = new WebSocket('ws://localhost:8974'); } catch (_) { wnpRetry(); return; }
    W.ws = ws;
    ws.onopen = () => {
      W.delay = 2000;
      setTimeout(() => { if (W.ws === ws && W.rev === null) W.rev = 'legacy'; }, 1000);
      W.iv = setInterval(wnpSend, 1000);
    };
    ws.onclose = ws.onerror = () => { if (W.ws === ws) { W.ws = null; wnpRetry(); } };
    ws.onmessage = e => {
      const d = String(e.data);
      if (W.rev === null) {
        if (d.startsWith('ADAPTER_VERSION ')) {
          const p = (d.split(';')[1] || '').split(' ')[1];
          W.rev = p ? '1' : 'legacy'; // only revision 1 is documented/verified; newer treated as 1
        } else W.rev = 'legacy';
        return;
      }
      wnpCmd(d);
      wnpSend();
    };
  }
  if (isYTM) wnpConnect();

  /* ---------- custom titlebar + settings menu ---------- */
  function buildBar() {
    if ($('#ytml-host')) return;
    const host = document.createElement('div');
    host.id = 'ytml-host';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
<style>
:host{all:initial}
:host{--bg:#212121;--fg:#f1f1f1;--hv:#3a3a3a;--bd:#3a3a3a;--mn:#2b2b2b}
:host([data-theme=light]){--bg:#f3f3f3;--fg:#1a1a1a;--hv:#dcdcdc;--bd:#cfcfcf;--mn:#fff}
*{box-sizing:border-box}
.bar{position:fixed;top:-32px;left:0;right:0;height:32px;display:flex;align-items:center;z-index:2147483647;
  background:var(--bg);color:var(--fg);border-bottom:1px solid var(--bd);font:12px 'Segoe UI',system-ui,sans-serif;user-select:none}
.ico{width:18px;height:18px;margin:0 8px 0 10px;flex:none}
.title{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{all:unset;width:44px;height:32px;display:grid;place-items:center;cursor:default;font-size:14px}
button:hover{background:var(--hv)} #close:hover{background:#e81123;color:#fff}
.menu{position:fixed;top:0;right:132px;min-width:190px;background:var(--mn);color:var(--fg);border:1px solid var(--bd);
  box-shadow:0 6px 18px #0006;z-index:2147483647;padding:4px 0;font:13px 'Segoe UI',system-ui,sans-serif}
.menu[hidden]{display:none}
.item{position:relative;display:flex;justify-content:space-between;gap:16px;padding:8px 14px;cursor:default;white-space:nowrap}
.item:hover{background:var(--hv)}
.subm{display:none;position:absolute;top:-5px;right:100%}
.sub:hover>.subm{display:block}
</style>
<div class="bar" id="bar">
  <svg class="ico" viewBox="0 0 176 176"><circle cx="88" cy="88" r="88" fill="#f00"/>
  <path fill="#fff" d="M88,46c23.1,0,42,18.8,42,42s-18.8,42-42,42s-42-18.8-42-42S64.9,46,88,46 M88,42c-25.4,0-46,20.6-46,46s20.6,46,46,46s46-20.6,46-46S113.4,42,88,42L88,42z"/>
  <polygon fill="#fff" points="72,111 111,87 72,65"/></svg>
  <span class="title" id="title">YouTube Music</span>
  <button id="gear" title="Settings">&#9881;</button>
  <button id="min" title="Minimize">&#8212;</button>
  <button id="max" title="Maximize">&#9633;</button>
  <button id="close" title="Close">&#10005;</button>
</div>
<div class="menu" id="menu" hidden>
  <div class="item" data-a="tray"><span>Close to Tray</span><span id="chk"></span></div>
  <div class="item" data-a="reset"><span>Reset Data</span></div>
  <div class="item sub"><span id="tlabel">Theme: System</span><span>&#9656;</span>
    <div class="menu subm">
      <div class="item" data-a="theme:light"><span>Light</span><span data-t="light"></span></div>
      <div class="item" data-a="theme:dark"><span>Dark</span><span data-t="dark"></span></div>
      <div class="item" data-a="theme:system"><span>System</span><span data-t="system"></span></div>
    </div>
  </div>
</div>`;
    document.documentElement.appendChild(host);
    const menu = $('#menu', root);

    const refresh = () => {
      const t = S.settings.theme;
      $('#chk', root).textContent = S.settings.close_to_tray ? '\u2713' : '';
      $('#tlabel', root).textContent = 'Theme: ' + t[0].toUpperCase() + t.slice(1);
      root.querySelectorAll('[data-t]').forEach(e => { e.textContent = e.dataset.t === t ? '\u2713' : ''; });
      const dark = t === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : t === 'dark';
      host.dataset.theme = dark ? 'dark' : 'light';
    };
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refresh);
    invoke('get_settings').then(s => { S.settings = s; refresh(); }).catch(() => refresh());

    $('#bar', root).addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      if (e.detail === 2) invoke('win_toggle_max'); else invoke('win_drag');
    });
    $('#gear', root).onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; };
    $('#min', root).onclick = () => invoke('win_minimize');
    $('#max', root).onclick = () => invoke('win_toggle_max');
    $('#close', root).onclick = () => invoke('win_close');
    document.addEventListener('mousedown', e => {
      if (!e.composedPath().includes(host)) menu.hidden = true;
    }, true);
    menu.addEventListener('click', async e => {
      const it = e.target.closest('[data-a]');
      if (!it) return;
      const a = it.dataset.a;
      if (a === 'tray') {
        S.settings.close_to_tray = !S.settings.close_to_tray;
        invoke('set_close_to_tray', { value: S.settings.close_to_tray });
      } else if (a.startsWith('theme:')) {
        S.settings.theme = a.slice(6);
        invoke('set_theme', { theme: S.settings.theme });
      } else if (a === 'reset') {
        menu.hidden = true;
        invoke('reset_data'); // native confirmation dialog is shown by the backend
        return;
      }
      refresh();
      if (a === 'tray' || a.startsWith('theme:')) menu.hidden = true;
    });

    const tEl = $('title');
    const setTitle = () => { $('#title', root).textContent = document.title || 'YouTube Music'; };
    if (tEl) new MutationObserver(setTitle).observe(tEl, { childList: true, characterData: true, subtree: true });
    setTitle();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildBar);
  else buildBar();
})();
