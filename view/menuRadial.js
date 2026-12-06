// mods/taskbar-lyrics/view/menuRadial.js
// Corner-docked 90-degree quarter-circle radial menu with 2 concentric parts:
// 1. Split quarter-circle Corner Core (R = 0..122): Back/Close half + Controls/Library switch half.
// 2. Single spacious Outer Ring (R = 132..404): displays either Library cards (书库 / 队列 / 歌单 / 电台 / 专辑 / 本地 / 歌曲)
//    or Controls cards (歌词 / 循环 / 打乱 / 主屏 / 音量 / 播放页), unfolding one-by-one from the screen edge on open and switch.

(function () {
  'use strict';

  const bridge = window.taskbarBridge;
  if (!bridge) {
    console.error('TaskbarBridge not available in radial menu view');
    return;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIEW_SIZE = 236;
  const EDGE_INSET = 4;

  // Compact two-part layout matching Like wheel proportions: Corner Core (R = 0..76) + Outer Ring (R = 82..224)
  const CORE_RADIUS = 76;
  const CORE_LABEL_R = 47;
  const OUTER_R_INNER = 82;
  const OUTER_R_OUTER = 224;
  const OUTER_R_LABEL = 160;
  const OUTER_SPAN_DEG = 86;
  const VISIBLE_LIBRARY_SLOTS = 5;

  const STAGGER_STEP_MS = 65;
  const RETRACT_STEP_MS = 26;

  const rootEl = document.getElementById('radialMenuRoot');
  const wheelSvg = document.getElementById('menuWheelSvg');
  const spinPrevBtn = document.getElementById('spinPrevBtn');
  const spinNextBtn = document.getElementById('spinNextBtn');

  // Wheel mode: 'library' (default) | 'controls' (toggled by Corner Core control half)
  let wheelMode = 'library';
  // Selected volume adjust mode inside controls wheel: wheel anywhere adjusts volume
  let isVolumeAdjustActive = false;

  // Navigation stack mirrors menu.js
  // Root: [] (书库 categories)
  // Entries: { type: 'queue' | 'category' | 'detail', category?: string, subtype?: string, item?: any, title: string }
  const navStack = [];

  let currentSong = { id: '', localId: '', title: '', artist: '', coverUrl: '' };

  let librarySummary = { playlistCount: 0, albumCount: 0, localSongCount: 0, radioCount: 3 };
  let currentCategoryItems = [];
  let currentRadioFeed = null;
  let currentDetailSongs = [];
  let currentDetailId = '';
  let isLoadingView = false;

  const queueState = { items: [], total: 0, page: 0, pageSize: 50, currentIndex: -1 };
  const localState = { page: 0, pageSize: 100, total: 0, items: [] };
  const detailState = { page: 0, pageSize: 100 };

  const controlState = {
    loopMode: 'all',
    volume: 100,
    isMuted: false,
    showLyrics: true,
    lyricsVisible: true,
    displayLabel: '主屏',
    displayCount: 1,
    taskbarEdge: 'bottom',
  };

  // Animation / lifecycle handles
  let openRaf1 = null;
  let openRaf2 = null;
  let launchRaf1 = null;
  let launchRaf2 = null;
  let closeCleanupTimer = null;
  let rotationRafId = null;

  // Outer rotary state
  let targetRotation = 0;
  let animatedRotation = 0;
  let outerEntries = [];
  let outerMeta = {
    count: 0,
    isRotary: false,
    visibleSlots: VISIBLE_LIBRARY_SLOTS,
    slotDeg: OUTER_SPAN_DEG / VISIBLE_LIBRARY_SLOTS,
    renderedViewKey: '',
    queueTotalPages: 1,
    canonicalStart: 182,
    canonicalEnd: 268,
    coverBox: { x: 0, y: 0, size: 160 },
  };

  // Live hover caption inside the Back half of Corner Core
  let coreBackSubEl = null;
  let coreBackDefaultSub = '书库';

  // Pointer arc-drag state
  let dragActive = false;
  let dragMoved = false;
  let dragPointerId = null;
  let dragStartAngleDeg = 0;
  let dragStartRotation = 0;
  let suppressClickUntil = 0;

  function getCornerMode() {
    if (controlState.taskbarEdge === 'top') return 'top-right';
    if (controlState.taskbarEdge === 'left') return 'bottom-left';
    return 'bottom-right';
  }

  function getGeometry() {
    const corner = getCornerMode();
    if (corner === 'top-right') {
      return {
        corner,
        cx: VIEW_SIZE - EDGE_INSET,
        cy: EDGE_INSET,
        midAngle: 135,
        dir: 1,
      };
    }
    if (corner === 'bottom-left') {
      return {
        corner,
        cx: EDGE_INSET,
        cy: VIEW_SIZE - EDGE_INSET,
        midAngle: 315,
        dir: 1,
      };
    }
    return {
      corner: 'bottom-right',
      cx: VIEW_SIZE - EDGE_INSET,
      cy: VIEW_SIZE - EDGE_INSET,
      midAngle: 225,
      dir: -1,
    };
  }

  function cancelPendingAnims() {
    if (openRaf1 !== null) { cancelAnimationFrame(openRaf1); openRaf1 = null; }
    if (openRaf2 !== null) { cancelAnimationFrame(openRaf2); openRaf2 = null; }
    if (launchRaf1 !== null) { cancelAnimationFrame(launchRaf1); launchRaf1 = null; }
    if (launchRaf2 !== null) { cancelAnimationFrame(launchRaf2); launchRaf2 = null; }
    if (closeCleanupTimer !== null) { clearTimeout(closeCleanupTimer); closeCleanupTimer = null; }
  }

  function stopRotationLoop() {
    if (rotationRafId !== null) {
      cancelAnimationFrame(rotationRafId);
      rotationRafId = null;
    }
  }

  function parseRgb(colorStr) {
    if (!colorStr) return null;
    let s = String(colorStr).trim();
    if (s.startsWith('rgb')) {
      const m = s.match(/\d+(\.\d+)?/g);
      if (m && m.length >= 3) return [Number(m[0]) || 0, Number(m[1]) || 0, Number(m[2]) || 0];
    }
    if (s.startsWith('#')) s = s.slice(1);
    if (s.length === 3) s = s.split('').map((c) => c + c).join('');
    if (s.length >= 6) {
      return [
        parseInt(s.substring(0, 2), 16) || 0,
        parseInt(s.substring(2, 4), 16) || 0,
        parseInt(s.substring(4, 6), 16) || 0,
      ];
    }
    return null;
  }

  function withAlpha(colorStr, alpha) {
    const rgb = parseRgb(colorStr);
    if (!rgb) return `rgba(99, 102, 241, ${alpha})`;
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  }

  function mixRgb(colorStr, targetRgb, ratio, alpha) {
    const rgb = parseRgb(colorStr);
    if (!rgb) return `rgba(${targetRgb[0]}, ${targetRgb[1]}, ${targetRgb[2]}, ${alpha})`;
    const r = Math.round(rgb[0] + (targetRgb[0] - rgb[0]) * ratio);
    const g = Math.round(rgb[1] + (targetRgb[1] - rgb[1]) * ratio);
    const b = Math.round(rgb[2] + (targetRgb[2] - rgb[2]) * ratio);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function applyTheme(theme) {
    if (!theme) return;
    const isDaylight = Boolean(theme.isDaylight);
    document.documentElement.classList.toggle('daylight', isDaylight);
    document.body.classList.toggle('daylight', isDaylight);
    const rootStyle = document.documentElement.style;
    const bg = theme.backgroundColor || (isDaylight ? '#f8f8fc' : '#12121a');
    const primary = theme.primaryColor || (isDaylight ? '#18181b' : '#f8fafc');
    const accent = theme.accentColor || (isDaylight ? '#ea580c' : '#6366f1');
    rootStyle.setProperty('--rm-accent', accent);
    rootStyle.setProperty('--rm-accent-soft', withAlpha(accent, isDaylight ? 0.18 : 0.28));
    rootStyle.setProperty('--rm-vol-fill', withAlpha(accent, isDaylight ? 0.26 : 0.36));
    rootStyle.setProperty('--rm-vol-fill-active', withAlpha(accent, isDaylight ? 0.42 : 0.58));
    rootStyle.setProperty('--rm-bg', withAlpha(bg, isDaylight ? 0.96 : 0.93));
    rootStyle.setProperty('--rm-bg-hover', mixRgb(bg, [255, 255, 255], isDaylight ? 0.45 : 0.12, isDaylight ? 0.99 : 0.97));
    rootStyle.setProperty('--rm-hub-bg', withAlpha(bg, isDaylight ? 0.97 : 0.95));
    rootStyle.setProperty('--rm-core-bg', withAlpha(bg, isDaylight ? 0.99 : 0.98));
    rootStyle.setProperty('--rm-action-bg', mixRgb(bg, parseRgb(accent) || [99, 102, 241], isDaylight ? 0.12 : 0.18, isDaylight ? 0.97 : 0.95));
    rootStyle.setProperty('--rm-text', primary);
    rootStyle.setProperty('--rm-sub', withAlpha(primary, isDaylight ? 0.64 : 0.7));
  }

  function truncate(str, maxChars) {
    const clean = String(str || '').trim();
    if (!clean) return '';
    return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function setCoreCaption(text) {
    if (!coreBackSubEl) return;
    coreBackSubEl.textContent = truncate(text || coreBackDefaultSub, 6);
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad),
    };
  }

  function buildSectorPath(cx, cy, rInner, rOuter, startDeg, endDeg) {
    const outerStart = polarToCartesian(cx, cy, rOuter, startDeg);
    const outerEnd = polarToCartesian(cx, cy, rOuter, endDeg);
    const innerEnd = polarToCartesian(cx, cy, rInner, endDeg);
    const innerStart = polarToCartesian(cx, cy, rInner, startDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    const sweep = endDeg >= startDeg ? 1 : 0;
    return [
      `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
      `A ${rOuter} ${rOuter} 0 ${largeArc} ${sweep} ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
      `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
      `A ${rInner} ${rInner} 0 ${largeArc} ${sweep ? 0 : 1} ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
      'Z',
    ].join(' ');
  }

  function buildPieSlicePath(cx, cy, r, startDeg, endDeg) {
    const p1 = polarToCartesian(cx, cy, r, startDeg);
    const p2 = polarToCartesian(cx, cy, r, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    const sweep = endDeg >= startDeg ? 1 : 0;
    return [
      `M ${cx} ${cy}`,
      `L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `A ${r} ${r} 0 ${largeArc} ${sweep} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      'Z',
    ].join(' ');
  }

  function computeSectorCoverBox(cx, cy, rInner, rOuter, startDeg, endDeg) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const steps = 10;
    for (let i = 0; i <= steps; i++) {
      const deg = startDeg + ((endDeg - startDeg) * i) / steps;
      const p1 = polarToCartesian(cx, cy, rInner, deg);
      const p2 = polarToCartesian(cx, cy, rOuter, deg);
      minX = Math.min(minX, p1.x, p2.x);
      maxX = Math.max(maxX, p1.x, p2.x);
      minY = Math.min(minY, p1.y, p2.y);
      maxY = Math.max(maxY, p1.y, p2.y);
    }
    const size = Math.ceil(Math.max(maxX - minX, maxY - minY)) + 16;
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    return {
      x: centerX - size / 2,
      y: centerY - size / 2,
      size,
    };
  }

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function appendIconPaths(group, iconName, className) {
    const add = (tag, attrs) => group.appendChild(createSvgEl(tag, { class: className, ...attrs }));
    switch (iconName) {
      case 'queue':
        add('line', { x1: '8', y1: '6', x2: '21', y2: '6' });
        add('line', { x1: '8', y1: '12', x2: '21', y2: '12' });
        add('line', { x1: '8', y1: '18', x2: '21', y2: '18' });
        add('line', { x1: '3', y1: '6', x2: '3.01', y2: '6' });
        add('line', { x1: '3', y1: '12', x2: '3.01', y2: '12' });
        add('line', { x1: '3', y1: '18', x2: '3.01', y2: '18' });
        break;
      case 'playlist':
        add('path', { d: 'M9 18V5l12-2v13' });
        add('circle', { cx: '6', cy: '18', r: '3' });
        add('circle', { cx: '18', cy: '16', r: '3' });
        break;
      case 'radio':
        add('circle', { cx: '12', cy: '12', r: '2' });
        add('path', { d: 'M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49' });
        add('path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14' });
        break;
      case 'album':
        add('circle', { cx: '12', cy: '12', r: '9' });
        add('circle', { cx: '12', cy: '12', r: '3' });
        break;
      case 'local':
        add('path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' });
        break;
      case 'song':
        add('polygon', { points: '6 4 20 12 6 20 6 4' });
        break;
      case 'prev':
        add('polyline', { points: '15 18 9 12 15 6' });
        break;
      case 'next':
        add('polyline', { points: '9 18 15 12 9 6' });
        break;
      case 'locate':
        add('circle', { cx: '12', cy: '12', r: '7' });
        add('circle', { cx: '12', cy: '12', r: '2' });
        add('line', { x1: '12', y1: '2', x2: '12', y2: '5' });
        add('line', { x1: '12', y1: '19', x2: '12', y2: '22' });
        add('line', { x1: '2', y1: '12', x2: '5', y2: '12' });
        add('line', { x1: '19', y1: '12', x2: '22', y2: '12' });
        break;
      case 'sliders':
        add('line', { x1: '4', y1: '21', x2: '4', y2: '14' });
        add('line', { x1: '4', y1: '10', x2: '4', y2: '3' });
        add('line', { x1: '12', y1: '21', x2: '12', y2: '12' });
        add('line', { x1: '12', y1: '8', x2: '12', y2: '3' });
        add('line', { x1: '20', y1: '21', x2: '20', y2: '16' });
        add('line', { x1: '20', y1: '12', x2: '20', y2: '3' });
        add('line', { x1: '1', y1: '14', x2: '7', y2: '14' });
        add('line', { x1: '9', y1: '8', x2: '15', y2: '8' });
        add('line', { x1: '17', y1: '16', x2: '23', y2: '16' });
        break;
      case 'library':
        add('path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' });
        add('path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' });
        break;
      case 'eye':
        add('path', { d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' });
        add('circle', { cx: '12', cy: '12', r: '3' });
        break;
      case 'eye-off':
        add('path', { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' });
        add('line', { x1: '1', y1: '1', x2: '23', y2: '23' });
        break;
      case 'loop-all':
        add('polyline', { points: '17 1 21 5 17 9' });
        add('path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' });
        add('polyline', { points: '7 23 3 19 7 15' });
        add('path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' });
        break;
      case 'loop-one':
        add('polyline', { points: '17 1 21 5 17 9' });
        add('path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' });
        add('polyline', { points: '7 23 3 19 7 15' });
        add('path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' });
        add('line', { x1: '12', y1: '9', x2: '12', y2: '15' });
        break;
      case 'loop-off':
        add('polyline', { points: '17 1 21 5 17 9' });
        add('path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' });
        add('line', { x1: '2', y1: '2', x2: '22', y2: '22' });
        break;
      case 'shuffle':
        add('polyline', { points: '16 3 21 3 21 8' });
        add('line', { x1: '4', y1: '20', x2: '21', y2: '3' });
        add('polyline', { points: '21 16 21 21 16 21' });
        add('line', { x1: '15', y1: '15', x2: '21', y2: '21' });
        add('line', { x1: '4', y1: '4', x2: '9', y2: '9' });
        break;
      case 'display':
        add('rect', { x: '2', y: '3', width: '20', height: '14', rx: '2', ry: '2' });
        add('line', { x1: '8', y1: '21', x2: '16', y2: '21' });
        add('line', { x1: '12', y1: '17', x2: '12', y2: '21' });
        break;
      case 'volume':
        add('polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' });
        add('path', { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' });
        add('path', { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' });
        break;
      case 'volume-mute':
        add('polygon', { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' });
        add('line', { x1: '23', y1: '9', x2: '17', y2: '15' });
        add('line', { x1: '17', y1: '9', x2: '23', y2: '15' });
        break;
      case 'player':
        add('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' });
        add('polyline', { points: '15 3 21 3 21 9' });
        add('line', { x1: '10', y1: '14', x2: '21', y2: '3' });
        break;
      case 'back':
        add('polyline', { points: '15 18 9 12 15 6' });
        break;
      case 'close':
        add('line', { x1: '18', y1: '6', x2: '6', y2: '18' });
        add('line', { x1: '6', y1: '6', x2: '18', y2: '18' });
        break;
      default:
        add('circle', { cx: '12', cy: '12', r: '6' });
        break;
    }
  }

  function createIconGroup(iconName, x, y, scale, className) {
    const g = createSvgEl('g', {
      transform: `translate(${(x - 12 * scale).toFixed(2)}, ${(y - 12 * scale).toFixed(2)}) scale(${scale})`,
    });
    appendIconPaths(g, iconName, className);
    return g;
  }

  // =========================================================================
  // Mode Switching, Navigation & Outer Ring Card Projection
  // =========================================================================

  function isCurrentPlayingSong(song) {
    if (!song) return false;
    const sid = song.id !== undefined && song.id !== null ? String(song.id) : '';
    if (sid && ((currentSong.localId && sid === currentSong.localId) || (currentSong.id && sid === currentSong.id))) {
      return true;
    }
    if (!currentSong.title) return false;
    const title = String(song.title || '').trim();
    if (!title || title !== currentSong.title) return false;
    const artist = String(song.artist || '').trim();
    if (currentSong.artist && artist && artist !== currentSong.artist) return false;
    return true;
  }

  function adjustVolumeBy(delta) {
    const nextVol = Math.max(0, Math.min(100, controlState.volume + delta));
    controlState.volume = nextVol;
    controlState.isMuted = nextVol === 0;
    bridge.sendPlaybackAction('setVolume', nextVol);
    updateControlsInPlace();
    setCoreCaption(`音量 ${nextVol}%`);
  }

  function toggleWheelMode() {
    isVolumeAdjustActive = false;
    wheelMode = wheelMode === 'controls' ? 'library' : 'controls';
    renderFullWheel({ animateOuter: true });
  }

  function navigateTo(entry) {
    isVolumeAdjustActive = false;
    wheelMode = 'library';
    navStack.push(entry);
    currentDetailId = '';
    if (entry.type === 'category') {
      isLoadingView = true;
      currentCategoryItems = [];
      if (entry.category === 'local') {
        localState.page = 0;
        localState.items = [];
        bridge.sendPlaybackAction('fetchLibraryCategory', { category: 'local', page: 0, query: '' });
      } else {
        bridge.sendPlaybackAction('fetchLibraryCategory', { category: entry.category });
      }
    } else if (entry.type === 'detail') {
      detailState.page = 0;
      if (entry.subtype === 'playlist') {
        isLoadingView = true;
        currentDetailSongs = [];
        currentDetailId = `playlist:${entry.item?.id}`;
        bridge.sendPlaybackAction('fetchLibraryPlaylistDetail', { playlist: entry.item });
      } else if (entry.subtype === 'album') {
        isLoadingView = true;
        currentDetailSongs = [];
        currentDetailId = `album:${entry.item?.id}`;
        bridge.sendPlaybackAction('fetchLibraryAlbumDetail', { album: entry.item });
      } else if (entry.subtype === 'daily') {
        isLoadingView = false;
        currentDetailSongs = currentRadioFeed?.dailySongs || [];
        currentDetailId = 'daily';
      }
    } else if (entry.type === 'queue') {
      isLoadingView = false;
      if (queueState.currentIndex >= 0) {
        const activePage = Math.floor(queueState.currentIndex / queueState.pageSize);
        if (activePage !== queueState.page) {
          bridge.sendPlaybackAction('fetchQueuePage', { page: activePage });
        }
      }
    }
    renderFullWheel({ animateOuter: true });
  }

  function navigateBack() {
    if (wheelMode === 'controls') {
      isVolumeAdjustActive = false;
      wheelMode = 'library';
      renderFullWheel({ animateOuter: true });
      return;
    }
    if (navStack.length > 0) {
      navStack.pop();
      isLoadingView = false;
      currentDetailId = '';
      renderFullWheel({ animateOuter: true });
      return;
    }
    bridge.closeMenu();
  }

  function resolveLoopMeta() {
    if (controlState.loopMode === 'one') return { icon: 'loop-one', label: '单曲循环', sub: '单曲重复' };
    if (controlState.loopMode === 'off') return { icon: 'loop-off', label: '顺序播放', sub: '播完停止' };
    return { icon: 'loop-all', label: '列表循环', sub: '循环播放' };
  }

  function buildControlCardItems() {
    const lyricsOn = controlState.showLyrics !== false && controlState.lyricsVisible !== false;
    const loopMeta = resolveLoopMeta();
    const isMutedNow = controlState.isMuted || controlState.volume === 0;
    const volLabel = isMutedNow ? '已静音' : `音量${controlState.volume}%`;
    const volStateClass = isVolumeAdjustActive
      ? 'is-on'
      : (isMutedNow ? 'is-muted' : '');
    return [
      {
        id: 'ctrl-lyrics',
        title: lyricsOn ? '歌词可视' : '歌词隐藏',
        sub: lyricsOn ? '点击隐藏' : '点击显示',
        icon: lyricsOn ? 'eye' : 'eye-off',
        isControl: true,
        stateClass: lyricsOn ? 'is-on' : 'is-off',
        onSelect: () => {
          isVolumeAdjustActive = false;
          bridge.sendPlaybackAction('toggleShowLyrics');
          updateControlsInPlace();
        },
      },
      {
        id: 'ctrl-loop',
        title: loopMeta.label,
        sub: loopMeta.sub,
        icon: loopMeta.icon,
        isControl: true,
        stateClass: '',
        onSelect: () => {
          isVolumeAdjustActive = false;
          bridge.sendPlaybackAction('toggleLoopMode');
          updateControlsInPlace();
        },
      },
      {
        id: 'ctrl-shuffle',
        title: '打乱队列',
        sub: '随机重排',
        icon: 'shuffle',
        isControl: true,
        stateClass: '',
        onSelect: () => {
          isVolumeAdjustActive = false;
          bridge.sendPlaybackAction('shuffleQueue');
          updateControlsInPlace();
          setCoreCaption('已打乱');
        },
      },
      {
        id: 'ctrl-display',
        title: truncate(controlState.displayLabel || '主屏', 5),
        sub: controlState.displayCount > 1 ? '点击切屏' : '当前屏幕',
        icon: 'display',
        isControl: true,
        stateClass: '',
        onSelect: () => {
          isVolumeAdjustActive = false;
          if (typeof bridge.switchDisplay === 'function') bridge.switchDisplay();
          updateControlsInPlace();
        },
      },
      {
        id: 'ctrl-volume',
        title: volLabel,
        sub: isVolumeAdjustActive ? '滚轮调音中' : '点选调音量',
        icon: isMutedNow ? 'volume-mute' : 'volume',
        isControl: true,
        isVolume: true,
        stateClass: volStateClass,
        onSelect: () => {
          isVolumeAdjustActive = !isVolumeAdjustActive;
          updateControlsInPlace();
          setCoreCaption(isVolumeAdjustActive ? '滚轮调音' : '');
        },
      },
      {
        id: 'ctrl-player',
        title: '播放页',
        sub: '打开主界面',
        icon: 'player',
        isControl: true,
        stateClass: '',
        onSelect: () => {
          isVolumeAdjustActive = false;
          if (typeof bridge.openPlayerPage === 'function') bridge.openPlayerPage();
        },
      },
    ];
  }

  function buildVolumeFillPath() {
    const effectiveVol = controlState.isMuted ? 0 : Math.max(0, Math.min(100, controlState.volume));
    if (effectiveVol <= 0) return '';
    const { cx, cy } = getGeometry();
    const rFill = OUTER_R_INNER + ((OUTER_R_OUTER - OUTER_R_INNER) * effectiveVol) / 100;
    return buildSectorPath(cx, cy, OUTER_R_INNER, rFill, outerMeta.canonicalStart, outerMeta.canonicalEnd);
  }

  function updateEntryCoverInPlace(entry, nextCoverUrl) {
    const cleanUrl = typeof nextCoverUrl === 'string' ? nextCoverUrl.trim() : '';
    const prevUrl = typeof entry.item.coverUrl === 'string' ? entry.item.coverUrl.trim() : '';
    if (cleanUrl === prevUrl) return;
    entry.item.coverUrl = cleanUrl;

    if (!cleanUrl) {
      if (entry.coverImgEl && entry.coverImgEl.parentNode) {
        entry.coverImgEl.parentNode.removeChild(entry.coverImgEl);
      }
      entry.coverImgEl = null;
      entry.group.classList.remove('has-cover');
      entry.group.classList.add('no-cover');
      return;
    }

    if (!entry.coverImgEl && entry.clippedFill) {
      const coverBox = outerMeta.coverBox;
      const imgEl = createSvgEl('image', {
        class: 'sector-cover',
        x: coverBox.x.toFixed(1),
        y: coverBox.y.toFixed(1),
        width: coverBox.size,
        height: coverBox.size,
        preserveAspectRatio: 'xMidYMid slice',
      });
      imgEl.addEventListener('error', () => {
        imgEl.style.display = 'none';
        entry.group.classList.remove('has-cover');
        entry.group.classList.add('no-cover');
      });
      if (entry.scrimEl && entry.scrimEl.parentNode === entry.clippedFill) {
        entry.clippedFill.insertBefore(imgEl, entry.scrimEl);
      } else {
        entry.clippedFill.appendChild(imgEl);
      }
      entry.coverImgEl = imgEl;
    }

    if (entry.coverImgEl) {
      entry.coverImgEl.style.display = '';
      entry.coverImgEl.setAttribute('href', cleanUrl);
      entry.group.classList.add('has-cover');
      entry.group.classList.remove('no-cover');
    }
  }

  function updateControlsInPlace() {
    if (wheelMode !== 'controls' || outerMeta.renderedViewKey !== 'controls' || !outerEntries.length) {
      return false;
    }
    const nextCards = buildControlCardItems();
    if (nextCards.length !== outerEntries.length) return false;
    for (let i = 0; i < outerEntries.length; i++) {
      const entry = outerEntries[i];
      const next = nextCards[i];
      if (entry.item.id !== next.id) return false;
      entry.item.title = next.title;
      entry.item.sub = next.sub;
      entry.item.icon = next.icon;
      entry.item.stateClass = next.stateClass;
      entry.group.classList.toggle('is-on', next.stateClass === 'is-on');
      entry.group.classList.toggle('is-off', next.stateClass === 'is-off');
      entry.group.classList.toggle('is-muted', next.stateClass === 'is-muted');
      if (entry.titleEl) entry.titleEl.textContent = truncate(next.title, 6);
      if (entry.subEl) entry.subEl.textContent = truncate(next.sub, 6);
      if (entry.titleTag) entry.titleTag.textContent = `${next.title} · ${next.sub}`;
      if (entry.volFillEl) {
        entry.volFillEl.setAttribute('d', buildVolumeFillPath());
      }
      if (entry.iconGroup) {
        while (entry.iconGroup.firstChild) entry.iconGroup.removeChild(entry.iconGroup.firstChild);
        appendIconPaths(entry.iconGroup, next.icon, 'outer-icon');
      }
    }
    return true;
  }

  function buildRootSubtitles() {
    return {
      'cat-queue': queueState.total > 0 ? `${queueState.total} 首` : '当前待播',
      'cat-playlists': librarySummary.playlistCount > 0 ? `${librarySummary.playlistCount} 个` : '自建与收藏',
      'cat-radio': 'FM / 每日推荐',
      'cat-albums': librarySummary.albumCount > 0 ? `${librarySummary.albumCount} 张` : '收藏专辑',
      'cat-local': librarySummary.localSongCount > 0 ? `${librarySummary.localSongCount} 首` : '本地曲库',
    };
  }

  function updateRootCardSubtitlesInPlace() {
    if (wheelMode !== 'library' || navStack.length !== 0 || outerMeta.renderedViewKey !== 'root' || !outerEntries.length) {
      return false;
    }
    const subs = buildRootSubtitles();
    for (let i = 0; i < outerEntries.length; i++) {
      const entry = outerEntries[i];
      const nextSub = subs[entry.item.id];
      if (nextSub !== undefined && entry.subEl) {
        entry.item.sub = nextSub;
        entry.subEl.textContent = truncate(nextSub, 7);
      }
    }
    return true;
  }

  function updateQueueActiveInPlace() {
    const top = navStack[navStack.length - 1];
    if (wheelMode !== 'library' || !top || top.type !== 'queue' || outerMeta.renderedViewKey !== `queue:${queueState.page}`) {
      return false;
    }
    const totalPages = Math.max(1, Math.ceil(queueState.total / queueState.pageSize));
    const wantsLocate = (
      queueState.currentIndex >= 0
      && Math.floor(queueState.currentIndex / queueState.pageSize) !== queueState.page
    );
    const locateSub = wantsLocate ? `第 ${queueState.currentIndex + 1} 首` : '';
    const hasLocateEntry = outerEntries.find((e) => e.item.id === 'queue-locate');
    if (
      outerMeta.queueTotalPages !== totalPages
      || Boolean(hasLocateEntry) !== wantsLocate
      || (hasLocateEntry && hasLocateEntry.item.sub !== locateSub)
    ) {
      return false;
    }
    const songEntries = outerEntries.filter((e) => !e.item.isAction && !e.item.empty);
    if (songEntries.length !== queueState.items.length) return false;
    for (let i = 0; i < songEntries.length; i++) {
      const q = queueState.items[i];
      const card = songEntries[i].item;
      if (
        !q
        || card.id !== `q-${q.index}`
        || card.title !== (q.title || '未知曲目')
        || card.sub !== (q.artist || '未知艺人')
        || card.songRef !== (q.ref || null)
      ) {
        return false;
      }
    }
    for (let i = 0; i < songEntries.length; i++) {
      const active = Boolean(queueState.items[i].active);
      songEntries[i].item.active = active;
      songEntries[i].group.classList.toggle('active-song', active);
      updateEntryCoverInPlace(songEntries[i], active ? currentSong.coverUrl : '');
    }
    return true;
  }

  function updateSongListActiveInPlace() {
    const top = navStack[navStack.length - 1];
    if (wheelMode !== 'library' || !top || !outerEntries.length) return false;
    if (top.type !== 'detail' && !(top.type === 'category' && top.category === 'local')) return false;
    for (let i = 0; i < outerEntries.length; i++) {
      const entry = outerEntries[i];
      if (!entry.item.rawSong) continue;
      const active = isCurrentPlayingSong(entry.item.rawSong);
      entry.item.active = active;
      entry.group.classList.toggle('active-song', active);
      updateEntryCoverInPlace(entry, active ? currentSong.coverUrl : '');
    }
    return true;
  }

  function buildOuterCardItems() {
    if (wheelMode === 'controls') {
      return {
        viewKey: 'controls',
        maxVisibleSlots: 6,
        items: buildControlCardItems(),
      };
    }

    if (isLoadingView) {
      return {
        viewKey: 'loading',
        maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
        items: [{ id: '__loading__', title: '加载中…', sub: '读取书库', icon: 'album', empty: true }],
      };
    }

    const top = navStack[navStack.length - 1];
    if (!top) {
      const subs = buildRootSubtitles();
      return {
        viewKey: 'root',
        maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
        items: [
          {
            id: 'cat-queue',
            title: '播放队列',
            sub: subs['cat-queue'],
            icon: 'queue',
            onSelect: () => navigateTo({ type: 'queue', title: '播放队列' }),
          },
          {
            id: 'cat-playlists',
            title: '歌单',
            sub: subs['cat-playlists'],
            icon: 'playlist',
            onSelect: () => navigateTo({ type: 'category', category: 'playlists', title: '歌单' }),
          },
          {
            id: 'cat-radio',
            title: '电台',
            sub: subs['cat-radio'],
            icon: 'radio',
            onSelect: () => navigateTo({ type: 'category', category: 'radio', title: '电台' }),
          },
          {
            id: 'cat-albums',
            title: '专辑',
            sub: subs['cat-albums'],
            icon: 'album',
            onSelect: () => navigateTo({ type: 'category', category: 'albums', title: '专辑' }),
          },
          {
            id: 'cat-local',
            title: '本地音乐',
            sub: subs['cat-local'],
            icon: 'local',
            onSelect: () => navigateTo({ type: 'category', category: 'local', title: '本地音乐' }),
          },
        ],
      };
    }

    if (top.type === 'queue') {
      if (!queueState.items.length) {
        return {
          viewKey: 'queue:empty',
          maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
          items: [{ id: '__empty__', title: '队列为空', sub: '去书库选歌', icon: 'queue', empty: true }],
        };
      }
      const cards = [];
      const totalPages = Math.max(1, Math.ceil(queueState.total / queueState.pageSize));
      if (queueState.page > 0) {
        cards.push({
          id: 'queue-prev-page',
          title: '上一页',
          sub: `${queueState.page}/${totalPages}`,
          icon: 'prev',
          isAction: true,
          onSelect: () => bridge.sendPlaybackAction('fetchQueuePage', { page: queueState.page - 1 }),
        });
      }
      if (
        queueState.currentIndex >= 0
        && Math.floor(queueState.currentIndex / queueState.pageSize) !== queueState.page
      ) {
        cards.push({
          id: 'queue-locate',
          title: '定位当前',
          sub: `第 ${queueState.currentIndex + 1} 首`,
          icon: 'locate',
          isAction: true,
          onSelect: () => bridge.sendPlaybackAction('jumpToActiveQueuePage'),
        });
      }
      queueState.items.forEach((item) => {
        const isActiveSong = Boolean(item.active);
        cards.push({
          id: `q-${item.index}`,
          title: item.title || '未知曲目',
          sub: item.artist || '未知艺人',
          songRef: item.ref || null,
          coverUrl: (isActiveSong && currentSong.coverUrl) ? currentSong.coverUrl : '',
          icon: 'song',
          active: isActiveSong,
          onSelect: () => {
            bridge.sendPlaybackAction('playQueueIndex', {
              index: item.index,
              ref: item.ref || undefined,
            });
          },
        });
      });
      if (queueState.page < totalPages - 1) {
        cards.push({
          id: 'queue-next-page',
          title: '下一页',
          sub: `${queueState.page + 2}/${totalPages}`,
          icon: 'next',
          isAction: true,
          onSelect: () => bridge.sendPlaybackAction('fetchQueuePage', { page: queueState.page + 1 }),
        });
      }
      return { viewKey: `queue:${queueState.page}`, maxVisibleSlots: VISIBLE_LIBRARY_SLOTS, items: cards };
    }

    if (top.type === 'category') {
      if (top.category === 'playlists') {
        if (!currentCategoryItems.length) {
          return {
            viewKey: 'playlists:empty',
            maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
            items: [{ id: '__empty__', title: '暂无歌单', sub: '请先登录', icon: 'playlist', empty: true }],
          };
        }
        return {
          viewKey: 'category:playlists',
          maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
          items: currentCategoryItems.map((pl) => ({
            id: `pl-${pl.id}`,
            title: pl.name || '未命名歌单',
            sub: pl.songCount > 0 ? `${pl.songCount} 首` : (pl.isLocal ? '本地歌单' : '在线歌单'),
            coverUrl: pl.coverUrl || '',
            icon: 'playlist',
            onSelect: () => navigateTo({ type: 'detail', subtype: 'playlist', item: pl, title: pl.name || '歌单' }),
          })),
        };
      }

      if (top.category === 'albums') {
        if (!currentCategoryItems.length) {
          return {
            viewKey: 'albums:empty',
            maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
            items: [{ id: '__empty__', title: '暂无专辑', sub: '收藏后可见', icon: 'album', empty: true }],
          };
        }
        return {
          viewKey: 'category:albums',
          maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
          items: currentCategoryItems.map((alb) => ({
            id: `alb-${alb.id}`,
            title: alb.name || '未知专辑',
            sub: alb.artist || `${alb.songCount || 0} 首`,
            coverUrl: alb.coverUrl || '',
            icon: 'album',
            onSelect: () => navigateTo({ type: 'detail', subtype: 'album', item: alb, title: alb.name || '专辑' }),
          })),
        };
      }

      if (top.category === 'radio') {
        const cards = [
          {
            id: 'radio-fm',
            title: '私人 FM',
            sub: '个性漫游',
            icon: 'radio',
            onSelect: () => {
              bridge.sendPlaybackAction('playRadioFm');
              bridge.closeMenu();
            },
          },
          {
            id: 'radio-daily',
            title: '每日推荐',
            sub: currentRadioFeed?.dailyCount ? `${currentRadioFeed.dailyCount} 首` : '每日精选',
            icon: 'song',
            onSelect: () => navigateTo({ type: 'detail', subtype: 'daily', title: '每日推荐' }),
          },
        ];
        const recs = currentRadioFeed?.recommendedCollections || [];
        recs.forEach((c) => {
          cards.push({
            id: `rec-${c.id}`,
            title: c.name || '推荐歌单',
            sub: c.songCount > 0 ? `${c.songCount} 首` : '推荐歌单',
            coverUrl: c.coverUrl || '',
            icon: 'playlist',
            onSelect: () => navigateTo({ type: 'detail', subtype: 'playlist', item: c, title: c.name || '推荐歌单' }),
          });
        });
        return { viewKey: 'category:radio', maxVisibleSlots: VISIBLE_LIBRARY_SLOTS, items: cards };
      }

      if (top.category === 'local') {
        if (!localState.items.length) {
          return {
            viewKey: 'local:empty',
            maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
            items: [{ id: '__empty__', title: '暂无本地曲', sub: '请先扫描', icon: 'local', empty: true }],
          };
        }
        const cards = [];
        const totalPages = Math.max(1, Math.ceil(localState.total / localState.pageSize));
        if (localState.page > 0) {
          cards.push({
            id: 'local-prev-page',
            title: '上一页',
            sub: `${localState.page}/${totalPages}`,
            icon: 'prev',
            isAction: true,
            onSelect: () => {
              isLoadingView = true;
              renderFullWheel({ animateOuter: true });
              bridge.sendPlaybackAction('fetchLibraryCategory', { category: 'local', page: localState.page - 1, query: '' });
            },
          });
        }
        localState.items.forEach((s) => {
          const isActiveSong = isCurrentPlayingSong(s);
          cards.push({
            id: `loc-${s.id}`,
            title: s.title || '未知曲目',
            sub: [s.artist || '本地', formatDuration(s.duration)].filter(Boolean).join(' · '),
            rawSong: s,
            coverUrl: (isActiveSong && currentSong.coverUrl) ? currentSong.coverUrl : '',
            active: isActiveSong,
            icon: 'song',
            onSelect: () => {
              bridge.sendPlaybackAction('playLibrarySong', { songId: s.id, contextType: 'local' });
            },
          });
        });
        if (localState.page < totalPages - 1) {
          cards.push({
            id: 'local-next-page',
            title: '下一页',
            sub: `${localState.page + 2}/${totalPages}`,
            icon: 'next',
            isAction: true,
            onSelect: () => {
              isLoadingView = true;
              renderFullWheel({ animateOuter: true });
              bridge.sendPlaybackAction('fetchLibraryCategory', { category: 'local', page: localState.page + 1, query: '' });
            },
          });
        }
        return { viewKey: `local:${localState.page}`, maxVisibleSlots: VISIBLE_LIBRARY_SLOTS, items: cards };
      }
    }

    if (top.type === 'detail') {
      if (!currentDetailSongs.length) {
        return {
          viewKey: 'detail:empty',
          maxVisibleSlots: VISIBLE_LIBRARY_SLOTS,
          items: [{ id: '__empty__', title: '暂无歌曲', sub: '列表为空', icon: 'song', empty: true }],
        };
      }
      const totalPages = Math.max(1, Math.ceil(currentDetailSongs.length / detailState.pageSize));
      const start = detailState.page * detailState.pageSize;
      const slice = currentDetailSongs.slice(start, start + detailState.pageSize);
      const contextType = top.subtype === 'daily' ? 'daily' : 'detail';
      const cards = [];
      if (detailState.page > 0) {
        cards.push({
          id: 'detail-prev-page',
          title: '上一页',
          sub: `${detailState.page}/${totalPages}`,
          icon: 'prev',
          isAction: true,
          onSelect: () => {
            detailState.page = Math.max(0, detailState.page - 1);
            renderFullWheel({ animateOuter: true });
          },
        });
      }
      slice.forEach((s) => {
        const isActiveSong = isCurrentPlayingSong(s);
        cards.push({
          id: `song-${s.id}`,
          title: s.title || '未知曲目',
          sub: [s.artist || '未知艺人', formatDuration(s.duration)].filter(Boolean).join(' · '),
          rawSong: s,
          coverUrl: (isActiveSong && currentSong.coverUrl) ? currentSong.coverUrl : '',
          active: isActiveSong,
          icon: 'song',
          onSelect: () => {
            bridge.sendPlaybackAction('playLibrarySong', { songId: s.id, contextType, filterQuery: '' });
          },
        });
      });
      if (detailState.page < totalPages - 1) {
        cards.push({
          id: 'detail-next-page',
          title: '下一页',
          sub: `${detailState.page + 2}/${totalPages}`,
          icon: 'next',
          isAction: true,
          onSelect: () => {
            detailState.page = Math.min(totalPages - 1, detailState.page + 1);
            renderFullWheel({ animateOuter: true });
          },
        });
      }
      return { viewKey: `detail:${currentDetailId}:${detailState.page}`, maxVisibleSlots: VISIBLE_LIBRARY_SLOTS, items: cards };
    }

    return { viewKey: 'empty', maxVisibleSlots: VISIBLE_LIBRARY_SLOTS, items: [] };
  }

  // =========================================================================
  // Outer Rotary Positioning & Smooth 60fps Spin
  // =========================================================================

  function wrapSlotDelta(index, rotOffset, count, visibleSlots) {
    const centerIndex = rotOffset + (visibleSlots - 1) / 2;
    let delta = ((index - centerIndex) % count + count) % count;
    if (delta >= count / 2) {
      delta -= count;
    }
    return delta;
  }

  function updateOuterRotaryPositions() {
    const { cx, cy, dir } = getGeometry();
    const { count, isRotary, visibleSlots, slotDeg } = outerMeta;
    const maxVisibleHalf = OUTER_SPAN_DEG / 2 + slotDeg * 0.65;

    for (let i = 0; i < outerEntries.length; i++) {
      const entry = outerEntries[i];
      const relSlot = isRotary
        ? wrapSlotDelta(entry.index, animatedRotation, count, visibleSlots)
        : (entry.index - (count - 1) / 2);

      entry.lastRelSlot = relSlot;
      const deltaDeg = dir * relSlot * slotDeg;
      const absDelta = Math.abs(deltaDeg);

      if (isRotary && absDelta > maxVisibleHalf) {
        entry.isVisibleSlot = false;
        entry.group.style.display = 'none';
        entry.group.style.pointerEvents = 'none';
        continue;
      }

      entry.isVisibleSlot = true;
      entry.group.style.display = '';
      let edgeAlpha = 1;
      if (isRotary) {
        const fadeStart = OUTER_SPAN_DEG / 2 - slotDeg * 0.25;
        if (absDelta > fadeStart) {
          edgeAlpha = Math.max(0, Math.min(1, 1 - (absDelta - fadeStart) / (slotDeg * 0.85)));
        }
      }
      entry.group.style.opacity = edgeAlpha.toFixed(3);
      entry.group.style.pointerEvents = edgeAlpha < 0.2 ? 'none' : '';
      entry.group.setAttribute('transform', `rotate(${deltaDeg.toFixed(2)}, ${cx}, ${cy})`);
      entry.labelGroup.setAttribute(
        'transform',
        `rotate(${(-deltaDeg).toFixed(2)}, ${entry.labelX.toFixed(2)}, ${entry.labelY.toFixed(2)})`,
      );
    }
  }

  function assignSequentialStaggerDelays(animateOuter) {
    const visibleEntries = outerEntries
      .filter((e) => e.isVisibleSlot)
      .sort((a, b) => a.lastRelSlot - b.lastRelSlot);

    for (let i = 0; i < outerEntries.length; i++) {
      outerEntries[i].visOrder = -1;
      outerEntries[i].launchGroup.style.transitionDelay = '0ms';
    }

    visibleEntries.forEach((entry, rank) => {
      entry.visOrder = rank;
      entry.launchGroup.style.transitionDelay = animateOuter ? `${rank * STAGGER_STEP_MS}ms` : '0ms';
    });
  }

  function clearOuterStaggerDelays() {
    for (let i = 0; i < outerEntries.length; i++) {
      outerEntries[i].launchGroup.style.transitionDelay = '0ms';
    }
  }

  function ensureRotationLoop() {
    if (rotationRafId !== null) return;
    clearOuterStaggerDelays();
    const step = () => {
      rotationRafId = null;
      const diff = targetRotation - animatedRotation;
      if (Math.abs(diff) < 0.002) {
        animatedRotation = targetRotation;
        updateOuterRotaryPositions();
        return;
      }
      animatedRotation += diff * 0.22;
      updateOuterRotaryPositions();
      rotationRafId = requestAnimationFrame(step);
    };
    rotationRafId = requestAnimationFrame(step);
  }

  function spinOuterBy(deltaSlots) {
    if (!outerMeta.isRotary) return;
    targetRotation += deltaSlots;
    ensureRotationLoop();
  }

  // =========================================================================
  // Split Quarter-Circle Corner Core (Half 1: Back/Close · Half 2: Controls/Library)
  // =========================================================================

  function renderSplitCornerCore(parentGroup) {
    const { corner, cx, cy } = getGeometry();
    const inControls = wheelMode === 'controls';
    const atSubView = navStack.length > 0;
    const canGoBack = inControls || atSubView;

    // Two clean pie halves across the 90-degree corner with a 2.4-degree seam on the 45-degree diagonal:
    // bottom-right: Back/Close along taskbar edge (181..223.8), Controls/Library along right edge (226.2..269)
    // top-right:    Controls/Library along right edge (91..133.8), Back/Close along taskbar edge (136.2..179)
    // bottom-left:  Controls/Library along left taskbar edge (271..313.8), Back/Close along bottom edge (316.2..359)
    let backSpan;
    let modeSpan;
    if (corner === 'top-right') {
      modeSpan = [91, 133.8];
      backSpan = [136.2, 179];
    } else if (corner === 'bottom-left') {
      modeSpan = [271, 313.8];
      backSpan = [316.2, 359];
    } else {
      backSpan = [181, 223.8];
      modeSpan = [226.2, 269];
    }

    // Half 1: 返回 / 收起
    const backMid = (backSpan[0] + backSpan[1]) / 2;
    const backPt = polarToCartesian(cx, cy, CORE_LABEL_R, backMid);
    coreBackDefaultSub = inControls
      ? '回书库'
      : (atSubView ? truncate(navStack[navStack.length - 1].title, 5) : '书库');

    const backGroup = createSvgEl('g', {
      class: 'core-half core-back',
      'data-core': 'back',
    });
    const backHintTag = createSvgEl('title');
    backHintTag.textContent = inControls
      ? '返回书库视图'
      : (atSubView ? '左键返回上一级 · 右键回到书库首页' : '点击收起轮盘');
    backGroup.appendChild(backHintTag);

    backGroup.appendChild(createSvgEl('path', {
      class: 'core-path',
      d: buildPieSlicePath(cx, cy, CORE_RADIUS, backSpan[0], backSpan[1]),
    }));
    backGroup.appendChild(createIconGroup(canGoBack ? 'back' : 'close', backPt.x, backPt.y - 9.5, 0.44, 'core-icon'));

    const backTitle = createSvgEl('text', {
      class: 'core-title',
      x: backPt.x.toFixed(2),
      y: (backPt.y + 2.5).toFixed(2),
    });
    backTitle.textContent = canGoBack ? '返回' : '收起';
    backGroup.appendChild(backTitle);

    coreBackSubEl = createSvgEl('text', {
      class: 'core-sub',
      x: backPt.x.toFixed(2),
      y: (backPt.y + 12.5).toFixed(2),
    });
    coreBackSubEl.textContent = coreBackDefaultSub;
    backGroup.appendChild(coreBackSubEl);

    backGroup.addEventListener('pointerenter', () => {
      setCoreCaption(inControls ? '切回书库' : (atSubView ? '右键回首页' : '关闭轮盘'));
    });
    backGroup.addEventListener('pointerleave', () => setCoreCaption(''));
    backGroup.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigateBack();
    });
    backGroup.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (wheelMode === 'controls' || navStack.length > 0) {
        wheelMode = 'library';
        isVolumeAdjustActive = false;
        navStack.length = 0;
        isLoadingView = false;
        currentDetailId = '';
        renderFullWheel({ animateOuter: true });
      }
    });
    parentGroup.appendChild(backGroup);

    // Half 2: 切出控制 / 切回书库 (refreshes outer wheel with sequential unfold!)
    const modeMid = (modeSpan[0] + modeSpan[1]) / 2;
    const modePt = polarToCartesian(cx, cy, CORE_LABEL_R, modeMid);

    const modeGroup = createSvgEl('g', {
      class: ['core-half', 'core-mode', inControls ? 'is-active' : ''].filter(Boolean).join(' '),
      'data-core': 'mode',
    });
    const modeHintTag = createSvgEl('title');
    modeHintTag.textContent = inControls ? '点击切回书库轮盘' : '点击切出控制功能轮盘（歌词/循环/打乱/主屏/音量/播放页）';
    modeGroup.appendChild(modeHintTag);

    modeGroup.appendChild(createSvgEl('path', {
      class: 'core-path',
      d: buildPieSlicePath(cx, cy, CORE_RADIUS, modeSpan[0], modeSpan[1]),
    }));
    modeGroup.appendChild(createIconGroup(inControls ? 'library' : 'sliders', modePt.x, modePt.y - 9.5, 0.43, 'core-icon'));

    const modeTitle = createSvgEl('text', {
      class: 'core-title',
      x: modePt.x.toFixed(2),
      y: (modePt.y + 2.5).toFixed(2),
    });
    modeTitle.textContent = inControls ? '书库' : '控制';
    modeGroup.appendChild(modeTitle);

    const modeSub = createSvgEl('text', {
      class: 'core-sub',
      x: modePt.x.toFixed(2),
      y: (modePt.y + 12.5).toFixed(2),
    });
    modeSub.textContent = inControls ? '切回列表' : '功能切换';
    modeGroup.appendChild(modeSub);

    modeGroup.addEventListener('pointerenter', () => {
      setCoreCaption(inControls ? '切回书库' : '切出控制');
    });
    modeGroup.addEventListener('pointerleave', () => setCoreCaption(''));
    modeGroup.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleWheelMode();
    });
    parentGroup.appendChild(modeGroup);
  }

  // =========================================================================
  // Full Two-Part Quarter-Circle Wheel Render
  // =========================================================================

  function renderFullWheel(options = {}) {
    const {
      animateOuter = true,
      preserveRotation = false,
    } = options;

    if (launchRaf1 !== null) { cancelAnimationFrame(launchRaf1); launchRaf1 = null; }
    if (launchRaf2 !== null) { cancelAnimationFrame(launchRaf2); launchRaf2 = null; }
    stopRotationLoop();

    const { corner, cx, cy, midAngle } = getGeometry();
    rootEl.classList.toggle('top-corner', corner === 'top-right');
    rootEl.classList.toggle('left-corner', corner === 'bottom-left');
    wheelSvg.setAttribute(
      'preserveAspectRatio',
      corner === 'top-right' ? 'xMaxYMin meet' : (corner === 'bottom-left' ? 'xMinYMax meet' : 'xMaxYMax meet'),
    );

    while (wheelSvg.firstChild) {
      wheelSvg.removeChild(wheelSvg.firstChild);
    }
    outerEntries = [];
    coreBackSubEl = null;

    const projected = buildOuterCardItems();
    const items = projected.items;
    const count = items.length;
    const maxVisible = projected.maxVisibleSlots || VISIBLE_LIBRARY_SLOTS;
    const isRotary = count > maxVisible;
    const visibleSlots = isRotary ? maxVisible : Math.max(1, count);
    const slotDeg = OUTER_SPAN_DEG / visibleSlots;
    const gapDeg = visibleSlots > 1 ? 1.9 : 0;

    const halfArc = (slotDeg - gapDeg) / 2;
    const canonicalStart = midAngle - halfArc;
    const canonicalEnd = midAngle + halfArc;
    const coverBox = computeSectorCoverBox(cx, cy, OUTER_R_INNER, OUTER_R_OUTER, canonicalStart, canonicalEnd);

    outerMeta = {
      count,
      isRotary,
      visibleSlots,
      slotDeg,
      renderedViewKey: projected.viewKey,
      queueTotalPages: Math.max(1, Math.ceil(queueState.total / queueState.pageSize)),
      canonicalStart,
      canonicalEnd,
      coverBox,
    };

    if (!preserveRotation || !isRotary) {
      const activeIdx = items.findIndex((it) => it.active);
      if (isRotary && activeIdx >= 0) {
        targetRotation = activeIdx - Math.floor(visibleSlots / 2);
        animatedRotation = targetRotation;
      } else {
        targetRotation = 0;
        animatedRotation = 0;
      }
    }

    if (spinPrevBtn && spinNextBtn) {
      spinPrevBtn.classList.toggle('hidden', !isRotary);
      spinNextBtn.classList.toggle('hidden', !isRotary);
    }

    // SVG defs: quarter-plane corner clip + canonical sector clip
    const defs = createSvgEl('defs');
    const cornerClip = createSvgEl('clipPath', { id: 'cornerQuadClip' });
    const clipRect = corner === 'top-right'
      ? { x: '-12', y: String(cy - 1), width: String(cx + 13), height: String(VIEW_SIZE - cy + 14) }
      : (corner === 'bottom-left'
        ? { x: String(cx - 1), y: '-12', width: String(VIEW_SIZE - cx + 14), height: String(cy + 13) }
        : { x: '-12', y: '-12', width: String(cx + 13), height: String(cy + 13) });
    cornerClip.appendChild(createSvgEl('rect', clipRect));
    defs.appendChild(cornerClip);

    const canonicalPathD = buildSectorPath(cx, cy, OUTER_R_INNER, OUTER_R_OUTER, canonicalStart, canonicalEnd);
    const canonicalClipId = 'outerCanonicalClip';
    const canonicalClip = createSvgEl('clipPath', { id: canonicalClipId });
    canonicalClip.appendChild(createSvgEl('path', { d: canonicalPathD }));
    defs.appendChild(canonicalClip);
    wheelSvg.appendChild(defs);

    const outerDial = createSvgEl('g', {
      class: 'outer-dial',
      'clip-path': 'url(#cornerQuadClip)',
    });
    wheelSvg.appendChild(outerDial);

    const contentPt = polarToCartesian(cx, cy, OUTER_R_LABEL, midAngle);
    const radMid = (midAngle * Math.PI) / 180;
    const popDx = (Math.cos(radMid) * 6).toFixed(2);
    const popDy = (Math.sin(radMid) * 6).toFixed(2);

    items.forEach((item, idx) => {
      const hasCover = typeof item.coverUrl === 'string' && item.coverUrl.trim().length > 0;
      const g = createSvgEl('g', {
        class: [
          'outer-sector',
          hasCover ? 'has-cover' : 'no-cover',
          item.active ? 'active-song' : '',
          item.isAction ? 'action-card' : '',
          item.isControl ? 'ctrl-card' : '',
          item.stateClass || '',
          item.empty ? 'empty-card' : '',
        ].filter(Boolean).join(' '),
        'data-id': item.id,
      });

      const titleTag = createSvgEl('title');
      titleTag.textContent = item.sub ? `${item.title} · ${item.sub}` : item.title;
      g.appendChild(titleTag);

      g.appendChild(createSvgEl('path', {
        class: 'sector-hit',
        d: canonicalPathD,
      }));

      const launchGroup = createSvgEl('g', { class: 'sector-launch' });
      launchGroup.style.transformOrigin = `${cx}px ${cy}px`;

      const popGroup = createSvgEl('g', { class: 'sector-pop' });
      const clippedFill = createSvgEl('g', { 'clip-path': `url(#${canonicalClipId})` });
      clippedFill.appendChild(createSvgEl('path', {
        class: 'sector-base',
        d: canonicalPathD,
      }));

      let volFillEl = null;
      if (item.isVolume) {
        volFillEl = createSvgEl('path', {
          class: 'sector-vol-fill',
          d: buildVolumeFillPath(),
        });
        clippedFill.appendChild(volFillEl);
      }

      let coverImgEl = null;
      if (hasCover) {
        coverImgEl = createSvgEl('image', {
          class: 'sector-cover',
          x: coverBox.x.toFixed(1),
          y: coverBox.y.toFixed(1),
          width: coverBox.size,
          height: coverBox.size,
          preserveAspectRatio: 'xMidYMid slice',
        });
        coverImgEl.setAttribute('href', item.coverUrl);
        coverImgEl.addEventListener('error', () => {
          coverImgEl.style.display = 'none';
          g.classList.remove('has-cover');
          g.classList.add('no-cover');
        });
        clippedFill.appendChild(coverImgEl);
      }

      const scrimEl = createSvgEl('path', {
        class: 'sector-scrim',
        d: canonicalPathD,
      });
      clippedFill.appendChild(scrimEl);
      popGroup.appendChild(clippedFill);

      popGroup.appendChild(createSvgEl('path', {
        class: 'sector-border',
        d: canonicalPathD,
      }));

      // Upright counter-rotated icon + title + subtitle
      const labelGroup = createSvgEl('g', { class: 'outer-label-group' });
      const iconGroup = createIconGroup(item.icon || 'song', contentPt.x, contentPt.y - 11.5, 0.45, 'outer-icon');
      labelGroup.appendChild(iconGroup);

      const titleEl = createSvgEl('text', {
        class: 'outer-title',
        x: contentPt.x.toFixed(2),
        y: (contentPt.y + 2).toFixed(2),
      });
      titleEl.textContent = truncate(item.title, 6);
      labelGroup.appendChild(titleEl);

      let subEl = null;
      if (item.sub) {
        subEl = createSvgEl('text', {
          class: 'outer-sub',
          x: contentPt.x.toFixed(2),
          y: (contentPt.y + 12.5).toFixed(2),
        });
        subEl.textContent = truncate(item.sub, 6);
        labelGroup.appendChild(subEl);
      }

      popGroup.appendChild(labelGroup);
      launchGroup.appendChild(popGroup);
      g.appendChild(launchGroup);

      outerEntries.push({
        index: idx,
        item,
        group: g,
        launchGroup,
        popGroup,
        clippedFill,
        scrimEl,
        coverImgEl,
        volFillEl,
        labelGroup,
        iconGroup,
        titleEl,
        subEl,
        titleTag,
        labelX: contentPt.x,
        labelY: contentPt.y,
        isVisibleSlot: false,
        lastRelSlot: 0,
        visOrder: -1,
      });

      g.addEventListener('pointerenter', () => {
        if (item.empty || dragActive) return;
        popGroup.style.transform = `translate(${popDx}px, ${popDy}px)`;
        setCoreCaption(item.title);
      });

      g.addEventListener('pointerleave', () => {
        popGroup.style.transform = '';
        setCoreCaption('');
      });

      g.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() < suppressClickUntil || item.empty) return;
        if (typeof item.onSelect === 'function') {
          item.onSelect();
        }
      });

      if (item.isVolume) {
        g.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          bridge.sendPlaybackAction('toggleMute');
        });
        g.addEventListener('wheel', (e) => {
          e.preventDefault();
          e.stopPropagation();
          adjustVolumeBy(e.deltaY < 0 ? 5 : -5);
        }, { passive: false });
      }

      outerDial.appendChild(g);
    });

    // Split Quarter-Circle Corner Core layer (rendered cleanly above outer dial)
    const coreLayer = createSvgEl('g', { class: 'core-layer' });
    renderSplitCornerCore(coreLayer);
    wheelSvg.appendChild(coreLayer);

    updateOuterRotaryPositions();
    assignSequentialStaggerDelays(animateOuter);

    if (!animateOuter) {
      outerDial.classList.add('launched');
    } else {
      launchRaf1 = requestAnimationFrame(() => {
        launchRaf1 = null;
        launchRaf2 = requestAnimationFrame(() => {
          launchRaf2 = null;
          if (!rootEl.classList.contains('closing')) {
            outerDial.classList.add('launched');
          }
        });
      });
    }
  }

  // =========================================================================
  // Rotation Gestures (Wheel, Arc Drag with Deferred Pointer Capture, Keys)
  // =========================================================================

  function clientToSvgPoint(clientX, clientY) {
    const rect = wheelSvg.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      return {
        x: ((clientX - rect.left) / rect.width) * VIEW_SIZE,
        y: ((clientY - rect.top) / rect.height) * VIEW_SIZE,
      };
    }
    return { x: clientX, y: clientY };
  }

  function pointerAngleDeg(clientX, clientY) {
    const pt = clientToSvgPoint(clientX, clientY);
    const { cx, cy } = getGeometry();
    return (Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI;
  }

  function shortestAngleDiff(a, b) {
    let diff = ((a - b + 540) % 360) - 180;
    if (diff < -180) diff += 360;
    return diff;
  }

  rootEl.addEventListener('wheel', (e) => {
    if (wheelMode === 'controls' && isVolumeAdjustActive) {
      e.preventDefault();
      if (e.deltaY === 0) return;
      adjustVolumeBy(e.deltaY < 0 ? 5 : -5);
      return;
    }
    if (!outerMeta.isRotary) return;
    if (e.target instanceof Element && e.target.closest('[data-id="ctrl-volume"]')) return;
    e.preventDefault();
    if (e.deltaY === 0) return;
    spinOuterBy(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  if (spinPrevBtn) {
    spinPrevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      spinOuterBy(-1);
    });
  }

  if (spinNextBtn) {
    spinNextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      spinOuterBy(1);
    });
  }

  const endDrag = () => {
    if (!dragActive) return;
    const pid = dragPointerId;
    dragActive = false;
    dragPointerId = null;
    if (pid !== null && typeof rootEl.releasePointerCapture === 'function') {
      try {
        if (!rootEl.hasPointerCapture || rootEl.hasPointerCapture(pid)) {
          rootEl.releasePointerCapture(pid);
        }
      } catch {}
    }
    if (dragMoved) {
      dragMoved = false;
      suppressClickUntil = Date.now() + 180;
      targetRotation = Math.round(targetRotation);
      ensureRotationLoop();
    }
  };

  rootEl.addEventListener('pointerdown', (e) => {
    if (!outerMeta.isRotary || e.button !== 0) return;
    if (!(e.target instanceof Element) || !e.target.closest('.outer-sector')) return;
    dragActive = true;
    dragMoved = false;
    dragPointerId = e.pointerId ?? null;
    dragStartAngleDeg = pointerAngleDeg(e.clientX, e.clientY);
    dragStartRotation = targetRotation;
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragActive || !outerMeta.isRotary) return;
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
      endDrag();
      return;
    }
    const currAngle = pointerAngleDeg(e.clientX, e.clientY);
    const dAngle = shortestAngleDiff(currAngle, dragStartAngleDeg);
    if (!dragMoved) {
      if (Math.abs(dAngle) < 3.5) return;
      dragMoved = true;
      if (dragPointerId !== null && typeof rootEl.setPointerCapture === 'function') {
        try {
          rootEl.setPointerCapture(dragPointerId);
        } catch {}
      }
    }
    const { dir } = getGeometry();
    targetRotation = dragStartRotation - (dir * dAngle) / outerMeta.slotDeg;
    ensureRotationLoop();
  });

  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', endDrag);

  // Clicking on transparent space outside the quarter-circle closes the wheel cleanly
  rootEl.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) return;
    if (e.target instanceof Element && e.target.closest('.outer-sector, .core-layer, .spin-btn')) return;
    const pt = clientToSvgPoint(e.clientX, e.clientY);
    const { cx, cy } = getGeometry();
    const dist = Math.hypot(pt.x - cx, pt.y - cy);
    if (dist > OUTER_R_OUTER + 10) {
      bridge.closeMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      bridge.closeMenu();
    } else if (e.key === 'Backspace') {
      navigateBack();
    } else if (wheelMode === 'controls' && isVolumeAdjustActive && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      adjustVolumeBy(e.key === 'ArrowUp' ? 5 : -5);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      spinOuterBy(-1);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      spinOuterBy(1);
    }
  });

  // =========================================================================
  // IPC Snapshot & Open/Close Lifecycle Integration
  // =========================================================================

  function resolveDisplayLabel(displayInfo) {
    if (!displayInfo) return '主屏';
    const target = typeof displayInfo.target === 'string' ? displayInfo.target : 'primary';
    if (target === 'wallpaper') return '壁纸屏';
    if (target === 'secondary') return displayInfo.isPrimary ? '主屏' : '副屏';
    if (target.startsWith('display:')) {
      const idx = Number(target.split(':')[1]);
      if (Number.isFinite(idx)) return `屏${idx + 1}`;
    }
    if (displayInfo.isPrimary === false) {
      const idx = Number(displayInfo.activeIndex);
      return Number.isFinite(idx) ? `副屏${idx + 1}` : '副屏';
    }
    return '主屏';
  }

  bridge.onSnapshot((data) => {
    if (!data) return;

    if (data.theme) applyTheme(data.theme);

    let controlsChanged = false;
    let geometryChanged = false;
    let outerChanged = false;
    let animateOuterOnChange = true;
    let preserveRot = false;

    const top = navStack[navStack.length - 1];

    if (data.song && typeof data.song === 'object') {
      const nextId = data.song.id !== undefined && data.song.id !== null ? String(data.song.id).trim() : '';
      const nextLocalId = data.song.localId !== undefined && data.song.localId !== null ? String(data.song.localId).trim() : '';
      const nextTitle = String(data.song.title || '').trim();
      const nextArtist = String(data.song.artist || '').trim();
      const nextCover = typeof data.song.coverUrl === 'string' ? data.song.coverUrl.trim() : '';
      const songChanged = (
        nextId !== currentSong.id
        || nextLocalId !== currentSong.localId
        || nextTitle !== currentSong.title
        || nextArtist !== currentSong.artist
        || nextCover !== currentSong.coverUrl
      );
      currentSong = { id: nextId, localId: nextLocalId, title: nextTitle, artist: nextArtist, coverUrl: nextCover };
      if (songChanged && wheelMode === 'library' && top) {
        if (top.type === 'queue') {
          updateQueueActiveInPlace();
        } else if (top.type === 'detail' || (top.type === 'category' && top.category === 'local')) {
          updateSongListActiveInPlace();
        }
      }
    }

    if (data.loopMode !== undefined) {
      controlState.loopMode = data.loopMode;
      controlsChanged = true;
    }
    if (typeof data.volume === 'number') {
      controlState.volume = data.volume;
      controlsChanged = true;
    }
    if (typeof data.isMuted === 'boolean') {
      controlState.isMuted = data.isMuted;
      controlsChanged = true;
    }
    if (data.lyricsVisible !== undefined) {
      controlState.lyricsVisible = Boolean(data.lyricsVisible);
      controlsChanged = true;
    }
    if (data.settings && data.settings.showLyrics !== undefined) {
      controlState.showLyrics = data.settings.showLyrics !== false;
      controlsChanged = true;
    }
    if (data.displayInfo) {
      const prevCorner = getCornerMode();
      controlState.displayLabel = resolveDisplayLabel(data.displayInfo);
      controlState.displayCount = Number(data.displayInfo.totalDisplays) || 1;
      if (typeof data.displayInfo.taskbarEdge === 'string' && data.displayInfo.taskbarEdge) {
        controlState.taskbarEdge = data.displayInfo.taskbarEdge;
      }
      if (getCornerMode() !== prevCorner) {
        geometryChanged = true;
      }
      controlsChanged = true;
    }

    if (data.queue !== undefined) {
      queueState.items = Array.isArray(data.queue) ? data.queue : [];
      if (typeof data.queueTotal === 'number') queueState.total = data.queueTotal;
      if (typeof data.queuePage === 'number') queueState.page = data.queuePage;
      if (typeof data.queuePageSize === 'number') queueState.pageSize = data.queuePageSize;
      if (typeof data.currentIndex === 'number') queueState.currentIndex = data.currentIndex;
      if (wheelMode === 'library') {
        if (!top) {
          if (!updateRootCardSubtitlesInPlace()) {
            outerChanged = true;
            animateOuterOnChange = false;
            preserveRot = true;
          }
        } else if (top.type === 'queue') {
          if (!updateQueueActiveInPlace()) {
            outerChanged = true;
            animateOuterOnChange = true;
            preserveRot = false;
          }
        }
      }
    }

    if (data.librarySummary) {
      librarySummary = { ...librarySummary, ...data.librarySummary };
      if (wheelMode === 'library' && !top && !updateRootCardSubtitlesInPlace()) {
        outerChanged = true;
        animateOuterOnChange = false;
        preserveRot = true;
      }
    }

    if (data.libraryCategoryData) {
      const catData = data.libraryCategoryData;
      if (top?.type === 'category' && top.category === catData.category) {
        isLoadingView = false;
        if (catData.category === 'radio') {
          currentRadioFeed = catData.radioFeed || null;
        } else if (catData.category === 'local') {
          localState.items = Array.isArray(catData.items) ? catData.items : [];
          localState.total = Number(catData.total) || localState.items.length;
          localState.page = Number(catData.page) || 0;
        } else {
          currentCategoryItems = Array.isArray(catData.items) ? catData.items : [];
        }
        if (wheelMode === 'library') {
          outerChanged = true;
          animateOuterOnChange = true;
          preserveRot = false;
        }
      }
    }

    if (data.libraryDetailData) {
      const det = data.libraryDetailData;
      const incomingId = `${det.type}:${det.id}`;
      const isMatchingCloudProgressive = (
        top?.type === 'detail'
        && top.subtype === 'playlist'
        && det.type === 'cloud'
        && det.id !== undefined
        && String(det.id) === String(top.item?.id)
      );
      if (top?.type === 'detail' && currentDetailId && (currentDetailId === incomingId || isMatchingCloudProgressive)) {
        isLoadingView = false;
        currentDetailSongs = Array.isArray(det.songs) ? det.songs : [];
        if (wheelMode === 'library') {
          outerChanged = true;
          animateOuterOnChange = true;
          preserveRot = false;
        }
      }
    }

    if (geometryChanged) {
      renderFullWheel({ animateOuter: false, preserveRotation: true });
    } else if (outerChanged) {
      renderFullWheel({ animateOuter: animateOuterOnChange, preserveRotation: preserveRot });
    } else if (controlsChanged && wheelMode === 'controls') {
      if (!updateControlsInPlace()) {
        renderFullWheel({ animateOuter: false, preserveRotation: true });
      }
    }
  });

  function triggerOpenSequence() {
    cancelPendingAnims();
    wheelMode = 'library';
    isVolumeAdjustActive = false;
    rootEl.classList.remove('closing');
    rootEl.classList.remove('visible');
    bridge.sendPlaybackAction('fetchLibrarySummary');
    renderFullWheel({ animateOuter: true, preserveRotation: false });
    openRaf1 = requestAnimationFrame(() => {
      openRaf1 = null;
      openRaf2 = requestAnimationFrame(() => {
        openRaf2 = null;
        if (!rootEl.classList.contains('closing')) {
          rootEl.classList.add('visible');
        }
      });
    });
  }

  if (typeof bridge.onMenuOpened === 'function') {
    bridge.onMenuOpened(() => {
      triggerOpenSequence();
    });
  }

  if (typeof bridge.onMenuClosed === 'function') {
    bridge.onMenuClosed(() => {
      cancelPendingAnims();
      stopRotationLoop();
      endDrag();

      // Reverse one-by-one retract stagger (outer edge back toward right screen edge)
      const visibleEntries = outerEntries
        .filter((e) => e.isVisibleSlot)
        .sort((a, b) => a.lastRelSlot - b.lastRelSlot);
      const visCount = visibleEntries.length;
      for (let i = 0; i < outerEntries.length; i++) {
        outerEntries[i].launchGroup.style.transitionDelay = '0ms';
      }
      visibleEntries.forEach((entry, rank) => {
        const revRank = Math.max(0, visCount - 1 - rank);
        entry.launchGroup.style.transitionDelay = `${revRank * RETRACT_STEP_MS}ms`;
      });

      const outerDial = wheelSvg.querySelector('.outer-dial');
      if (outerDial) outerDial.classList.remove('launched');

      rootEl.classList.remove('visible');
      rootEl.classList.add('closing');

      // Reset view state and release heavy arrays when hidden
      wheelMode = 'library';
      isVolumeAdjustActive = false;
      currentCategoryItems = [];
      currentDetailSongs = [];
      currentDetailId = '';
      currentRadioFeed = null;
      localState.items = [];
      navStack.length = 0;
      isLoadingView = false;

      // Clear DOM entries and decoded cover art images once retract animation finishes
      closeCleanupTimer = setTimeout(() => {
        closeCleanupTimer = null;
        if (rootEl.classList.contains('closing')) {
          while (wheelSvg.firstChild) {
            wheelSvg.removeChild(wheelSvg.firstChild);
          }
          coreBackSubEl = null;
          outerEntries = [];
          outerMeta.renderedViewKey = '';
        }
      }, 300);
    });
  }

  // Fallback for standalone preview outside Electron lifecycle
  if (typeof bridge.onMenuOpened !== 'function') {
    triggerOpenSequence();
  }
})();
