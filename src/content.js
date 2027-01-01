// 在 chess.com 頁面上讀取著法列表、判斷是否允許分析，並顯示浮動面板。
// 真人對局進行中一律不分析（chess.com Fair Play 規則，友誼賽也一樣）。
(() => {
  // 插件更新後，新版會自動注入到已開的分頁；先清掉舊版留下的面板，舊版看到後也會自己停下來。
  const INSTANCE = String(Math.random());
  document.documentElement.dataset.crbInstance = INSTANCE;
  document.getElementById('crb-panel')?.remove();
  document.getElementById('crb-arrow')?.remove();
  const alive = () => !!chrome.runtime?.id && document.documentElement.dataset.crbInstance === INSTANCE;

  const DEFAULTS = {
    enabled: true,
    showBestMove: false,
    showArrow: true,
    liveDepth: 16,
    reportDepth: 14,
    panelScale: 1,
    autoOpenReport: false,
  };
  const SCALES = [0.85, 1, 1.2, 1.4, 1.6];
  const SAN_RE = /^(O-O-O|O-O|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?)[+#]?/;
  const RESULT_RE = /^(1-0|0-1|½-½|1\/2-1\/2)$/;
  const CLASS_INFO = {
    best: ['Best', '#5c9e31'],
    excellent: ['Excellent', '#7fa650'],
    good: ['Good', '#95b776'],
    book: ['Book', '#a88865'],
    inaccuracy: ['Inaccuracy', '#e6b422'],
    mistake: ['Mistake', '#e58f2a'],
    blunder: ['Blunder', '#ca3431'],
  };

  let settings = { ...DEFAULTS };
  let lastKey = '';
  let lastResult = null;
  let panel = null;

  // ---------- 讀取頁面 ----------

  function moveListRoot() {
    return document.querySelector(
      'wc-simple-move-list, wc-move-list, vertical-move-list, .move-list-component, .move-list, .play-controller-moves'
    );
  }

  function sanFromNode(node) {
    const clone = node.cloneNode(true);
    clone.querySelectorAll('[data-figurine]').forEach((el) => {
      el.replaceWith(document.createTextNode(el.getAttribute('data-figurine')));
    });
    const text = clone.textContent.replace(/\s+/g, '').replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O');
    const m = text.match(SAN_RE);
    return m ? m[0] : null;
  }

  function readMoves() {
    const root = moveListRoot();
    if (!root) return null;
    let nodes = [...root.querySelectorAll('.node.main-line-ply')];
    if (!nodes.length) {
      nodes = [...root.querySelectorAll('.node.white-move, .node.black-move, .move .white, .move .black')].filter(
        (n) => !n.closest('[class*="subline"], [class*="variation"]')
      );
    }
    const sans = [];
    let selected = -1;
    for (const n of nodes) {
      const san = sanFromNode(n);
      if (!san) continue;
      sans.push(san);
      if (n.classList.contains('selected') || n.querySelector('.selected')) selected = sans.length;
    }
    // 沒有選中任何一步：可能退回了起始局面，也可能只是還沒標示，看棋盤來分辨
    const ply = selected > 0 ? selected : atStartPosition() ? 0 : sans.length;
    return { sans, ply };
  }

  // 棋盤上是不是起始局面。棋子的 class 是「piece wp square-52」（第 5 直行、第 2 橫列）。
  function atStartPosition() {
    const els = [...(findBoard()?.querySelectorAll('.piece') || [])];
    if (els.length !== 32) return false;
    return els.every((el) => {
      const code = [...el.classList].find((c) => PIECE_CODES.includes(c));
      const sq = el.className.match(/\bsquare-([1-8])([1-8])\b/);
      if (!code || !sq) return false;
      const file = Number(sq[1]);
      const type = { 1: 'rnbqkbnr'[file - 1], 2: 'p', 7: 'p', 8: 'rnbqkbnr'[file - 1] }[sq[2]];
      return code === (Number(sq[2]) <= 2 ? 'w' : 'b') + type;
    });
  }

  // 只算看得見的元素：chess.com 對局結束後常常只是把按鈕藏起來，元素還留在頁面上。
  function visible(el) {
    if (!el || !el.getClientRects().length) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0;
  }

  const LIVE_SEL =
    '.resign-button-component, .draw-button-component, .abort-button-component, ' +
    '[data-cy="resign-button-with-confirmation"], [data-cy="draw-button"], [data-cy="abort-button"], ' +
    'button[aria-label="Resign"], button[aria-label="Abort"], button[aria-label="Offer Draw"], ' +
    'button[aria-label="認輸"], button[aria-label="提和"], button[aria-label="中止"]';
  const LIVE_TEXT = /^(Resign|Abort|Offer Draw|Draw|認輸|投降|中止|提和|求和)$/;
  const OVER_SEL =
    '.game-over-modal-content, [class*="game-over-modal"], [class*="game-over-header"], [class*="game-over-buttons"], ' +
    '[class*="game-review-buttons"], [data-cy*="game-over"], [data-cy*="rematch"]';
  const OVER_TEXT = /^(Game Review|Rematch|New \d+ min|對局回顧|棋局回顧|遊戲回顧|再來一局|重賽|再下一局|新的 ?\d+ ?分鐘)/;

  function hasLiveControls() {
    if ([...document.querySelectorAll(LIVE_SEL)].some(visible)) return true;
    return [...document.querySelectorAll('button')].some((b) => LIVE_TEXT.test(b.textContent.trim()) && visible(b));
  }

  function isGameOver() {
    if ([...document.querySelectorAll(OVER_SEL)].some(visible)) return true;
    if ([...document.querySelectorAll('button, a')].some((b) => OVER_TEXT.test(b.textContent.trim()) && visible(b))) return true;
    const root = moveListRoot();
    if (!root) return false;
    const resultEl = root.querySelector('.game-result, [class*="game-result"], [class*="result-row"]');
    if (resultEl && RESULT_RE.test(resultEl.textContent.trim())) return true;
    return [...root.querySelectorAll('div, span')].some(
      (el) => el.childElementCount === 0 && RESULT_RE.test(el.textContent.trim())
    );
  }

  // 'analysis'：分析棋盤或對電腦，可即時分析
  // 'review'：對局已結束，可分析
  // 'blocked'：真人對局進行中（或無法確定已結束），停用
  // 'none'：頁面上沒有棋局
  function pageMode() {
    const path = location.pathname;
    if (/^\/(analysis|play\/computer|computer)/.test(path)) return 'analysis';
    if (!moveListRoot() && !findBoard()) return 'none';
    // 看得見認輸／提和等按鈕就是進行中（安全優先）；看不見了，再確認有結束訊號才解鎖
    if (hasLiveControls()) return 'blocked';
    if (isGameOver()) return 'review';
    return 'blocked';
  }

  // 賽後預先分析的鍵值：跟 report.js 用同一個算法（settings.js 的 preKey）。
  function preKey(sans, depth) {
    let h = 5381;
    const str = sans.join(' ');
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return `pre:${depth}:${(h >>> 0).toString(36)}:${sans.length}`;
  }

  function readPlayers() {
    const names = [...document.querySelectorAll('[data-test-element="user-tagline-username"], .user-username-component, .cc-user-username-component')]
      .map((el) => el.textContent.trim())
      .filter(Boolean);
    const flipped = findBoard()?.classList.contains('flipped');
    // 上方是對手、下方是自己；未翻轉時下方是白方。
    if (names.length >= 2) {
      const [top, bottom] = names;
      return flipped ? { white: top, black: bottom, me: 'b' } : { white: bottom, black: top, me: 'w' };
    }
    return { white: '白方', black: '黑方', me: flipped ? 'b' : 'w' };
  }

  function readResult() {
    const root = moveListRoot();
    const el = root && [...root.querySelectorAll('div, span')].find((e) => e.childElementCount === 0 && RESULT_RE.test(e.textContent.trim()));
    return el ? el.textContent.trim() : '*';
  }

  function findBoard() {
    return document.querySelector('wc-chess-board, chess-board, #board-single, #board-play-computer, #board-analysis-board');
  }

  // ---------- 面板 ----------

  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'crb-panel';
    panel.innerHTML = `
      <div class="crb-head">
        <span class="crb-title">♞ 勝率分析</span>
        <span class="crb-tools">
          <button class="crb-smaller" title="縮小">A−</button>
          <button class="crb-bigger" title="放大">A+</button>
          <button class="crb-min" title="收合">–</button>
        </span>
      </div>
      <div class="crb-body">
        <div class="crb-status"></div>
        <div class="crb-eval">
          <div class="crb-bar"><div class="crb-bar-white"></div><span class="crb-bar-text"></span></div>
          <div class="crb-wins"><span class="crb-w"></span><span class="crb-b"></span></div>
        </div>
        <div class="crb-last"></div>
        <div class="crb-best"></div>
        <label class="crb-toggle"><input type="checkbox" class="crb-best-toggle"> 顯示 Best Move <kbd>Alt+B</kbd></label>
        <button class="crb-report">賽後復盤</button>
      </div>`;
    panel.style.zoom = settings.panelScale;
    document.body.appendChild(panel);
    chrome.storage.local.get('panelPos').then(({ panelPos }) => {
      if (!panel || !Number.isFinite(panelPos?.left) || !Number.isFinite(panelPos?.top)) return;
      // 存的是畫面上的座標；left/top 要換算成縮放前的
      const z = Number(panel.style.zoom) || 1;
      panel.style.left = `${Math.min(Math.max(0, panelPos.left), window.innerWidth - 80) / z}px`;
      panel.style.top = `${Math.min(Math.max(0, panelPos.top), window.innerHeight - 40) / z}px`;
      panel.style.right = 'auto';
    });

    const resize = (dir) => {
      const i = SCALES.indexOf(settings.panelScale);
      const next = SCALES[Math.max(0, Math.min(SCALES.length - 1, (i < 0 ? 1 : i) + dir))];
      chrome.storage.sync.set({ panelScale: next });
    };
    panel.querySelector('.crb-smaller').addEventListener('click', () => resize(-1));
    panel.querySelector('.crb-bigger').addEventListener('click', () => resize(1));
    panel.querySelector('.crb-min').addEventListener('click', () => {
      panel.classList.toggle('crb-collapsed');
    });
    panel.querySelector('.crb-best-toggle').addEventListener('change', (e) => {
      chrome.storage.sync.set({ showBestMove: e.target.checked });
    });
    panel.querySelector('.crb-report').addEventListener('click', openReport);
    makeDraggable(panel, panel.querySelector('.crb-head'));
  }

  // 改變縮放時，讓面板左上角留在畫面上同一個位置
  function applyScale() {
    const old = Number(panel.style.zoom) || 1;
    const z = settings.panelScale;
    if (old === z) return;
    for (const k of ['left', 'top']) {
      const v = parseFloat(panel.style[k]);
      if (Number.isFinite(v)) panel.style[k] = `${(v * old) / z}px`;
    }
    panel.style.zoom = z;
  }

  function makeDraggable(el, handle) {
    let sx, sy, ox, oy;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      // 面板有 zoom，left/top 以縮放前的座標計算。
      const z = Number(el.style.zoom) || 1;
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left / z; oy = r.top / z;
      let moved = false;
      const move = (ev) => {
        moved = true;
        el.style.left = `${ox + (ev.clientX - sx) / z}px`;
        el.style.top = `${oy + (ev.clientY - sy) / z}px`;
        el.style.right = 'auto';
      };
      const up = () => {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        if (!moved) return; // 只是點一下，沒有移動
        chrome.storage.local.set({ panelPos: { left: parseFloat(el.style.left) * z, top: parseFloat(el.style.top) * z } });
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  function setStatus(text, kind = '') {
    if (!panel) return;
    const s = panel.querySelector('.crb-status');
    s.textContent = text;
    s.className = `crb-status ${kind}`;
  }

  // 對局進行中、沒有棋局或已停用時，把面板和箭頭整個從頁面移除，不留任何元素。
  function removePanel() {
    panel?.remove();
    panel = null;
    clearArrow();
  }

  function render(mode) {
    if (!alive()) return;
    if (!settings.enabled || (mode !== 'analysis' && mode !== 'review')) return removePanel();
    if (!panel) buildPanel();
    applyScale();
    panel.querySelector('.crb-best-toggle').checked = settings.showBestMove;
    renderReportButton();

    const r = lastResult;
    if (!r) return;

    panel.querySelector('.crb-bar-white').style.width = `${r.winW.toFixed(1)}%`;
    panel.querySelector('.crb-bar-text').textContent = r.scoreText;
    panel.querySelector('.crb-w').textContent = `白 ${r.winW.toFixed(0)}%`;
    panel.querySelector('.crb-b').textContent = `黑 ${(100 - r.winW).toFixed(0)}%`;

    const last = panel.querySelector('.crb-last');
    if (r.last) {
      const [label, color] = CLASS_INFO[r.last.cls];
      const num = Math.ceil(r.last.ply / 2) + (r.last.color === 'w' ? '.' : '...');
      const d = r.last.deltaMover;
      const sign = d >= 0 ? '+' : '−';
      last.innerHTML = '';
      const line1 = document.createElement('div');
      line1.innerHTML = `<b></b> <span class="crb-badge"></span>`;
      line1.querySelector('b').textContent = `${num} ${r.last.san}`;
      const badge = line1.querySelector('.crb-badge');
      badge.textContent = label;
      badge.style.background = color;
      const line2 = document.createElement('div');
      line2.className = 'crb-delta';
      const moverName = r.last.color === 'w' ? '白方' : '黑方';
      const before = r.last.color === 'w' ? r.last.winBeforeW : 100 - r.last.winBeforeW;
      const after = r.last.color === 'w' ? r.last.winAfterW : 100 - r.last.winAfterW;
      line2.textContent = `${moverName}勝率 ${before.toFixed(0)}% → ${after.toFixed(0)}%（${sign}${Math.abs(d).toFixed(1)}）`;
      line2.classList.toggle('crb-neg', d < -2);
      last.append(line1, line2);
      if (r.last.why) {
        const why = document.createElement('div');
        why.className = 'crb-why';
        why.textContent = r.last.why;
        last.append(why);
      }
      if (settings.showBestMove && r.last.cls !== 'best' && r.last.bestSan) {
        const line3 = document.createElement('div');
        line3.className = 'crb-muted';
        line3.textContent = `這步的 Best Move 是 ${r.last.bestSan}${r.last.betterWhy ? `，因為${r.last.betterWhy}` : ''}`;
        last.append(line3);
      }
    } else {
      last.textContent = '起始局面';
    }

    const best = panel.querySelector('.crb-best');
    best.hidden = !settings.showBestMove;
    if (settings.showBestMove && r.best) {
      best.innerHTML = '<div class="crb-best-move"></div><ul class="crb-reasons"></ul><div class="crb-pv"></div>';
      best.querySelector('.crb-best-move').textContent = `Best Move：${r.best.pvSan[0] || r.best.uci}`;
      const ul = best.querySelector('.crb-reasons');
      for (const t of r.best.reasons || []) {
        const li = document.createElement('li');
        li.textContent = t;
        ul.append(li);
      }
      best.querySelector('.crb-pv').textContent = `接下來：${r.best.pvSan.join(' ')}`;
      if (settings.showArrow) drawArrow(r.best.uci);
      else clearArrow();
    } else {
      best.textContent = '';
      clearArrow();
    }
    setStatus(`深度 ${r.depth}${r.parsedAll ? '' : '（部分著法無法解析）'}`);
  }

  // ---------- 棋盤箭頭 ----------

  function clearArrow() {
    document.getElementById('crb-arrow')?.remove();
  }

  function drawArrow(uci) {
    const board = findBoard();
    if (!board || !uci) return clearArrow();
    let svg = document.getElementById('crb-arrow');
    if (!svg || svg.parentElement !== board) {
      clearArrow();
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.id = 'crb-arrow';
      svg.setAttribute('viewBox', '0 0 100 100');
      board.appendChild(svg);
    }
    const flipped = board.classList.contains('flipped');
    const center = (sq) => {
      const f = sq.charCodeAt(0) - 97;
      const r = Number(sq[1]) - 1;
      const x = (flipped ? 7 - f : f) * 12.5 + 6.25;
      const y = (flipped ? r : 7 - r) * 12.5 + 6.25;
      return [x, y];
    };
    const [x1, y1] = center(uci.slice(0, 2));
    const [x2, y2] = center(uci.slice(2, 4));
    const len = Math.hypot(x2 - x1, y2 - y1);
    const ex = x2 - ((x2 - x1) / len) * 2.4;
    const ey = y2 - ((y2 - y1) / len) * 2.4;
    svg.innerHTML = `
      <defs><marker id="crb-head" markerWidth="3" markerHeight="3" refX="1.2" refY="1.5" orient="auto">
        <path d="M0,0 L3,1.5 L0,3 z" fill="rgba(40,140,255,0.85)"/></marker></defs>
      <line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke="rgba(40,140,255,0.85)" stroke-width="2.2"
        stroke-linecap="round" marker-end="url(#crb-head)"/>`;
  }

  // ---------- 主流程 ----------

  // ---------- 取得 chess.com 的棋子樣式 ----------
  // chess.com 棋盤上的棋子是 <div class="piece wp ...">，圖檔放在 background-image。
  // 讀出網址樣板後交給 background 下載存起來，賽後復盤頁就能用一樣的棋子。
  const PIECE_CODES = ['wp', 'wn', 'wb', 'wr', 'wq', 'wk', 'bp', 'bn', 'bb', 'br', 'bq', 'bk'];
  let pieceTemplateSent = null;

  function harvestPieces() {
    for (const el of document.querySelectorAll('.piece')) {
      const code = [...el.classList].find((c) => PIECE_CODES.includes(c));
      if (!code) continue;
      const m = getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/);
      if (!m) continue;
      const url = new URL(m[1], location.href).href;
      const re = new RegExp(`/${code}\\.(png|svg|webp)`);
      if (!re.test(url)) continue;
      const template = url.replace(re, '/{p}.$1');
      if (template === pieceTemplateSent) return;
      pieceTemplateSent = template;
      chrome.runtime.sendMessage({ type: 'harvest-pieces', template }).catch(() => {});
      return;
    }
  }

  async function update() {
    // 已經有新版接手這個頁面，舊版就什麼都不做
    if (!alive()) return;
    harvestPieces();
    if (!settings.enabled) return removePanel();
    const mode = pageMode();
    // 只有看過這盤「進行中」（有認輸等按鈕）才算剛結束；打開以前的對局不算
    if (mode === 'blocked' && hasLiveControls()) liveSans = readMoves()?.sans || null;
    if (mode === 'review') {
      const all = readMoves();
      const justEnded = !!liveSans?.length && !!all && liveSans.every((san, i) => all.sans[i] === san);
      liveSans = null;
      if (all) prepareReview(all.sans);
      if (justEnded) {
        render(mode);
        panel?.classList.add('crb-attn');
        setTimeout(() => panel?.classList.remove('crb-attn'), 4000);
        if (settings.autoOpenReport) setTimeout(openReport, 1500);
      }
    }
    if (mode !== 'analysis' && mode !== 'review') {
      lastKey = '';
      lastResult = null;
      render(mode);
      return;
    }
    const data = readMoves();
    if (!data) {
      render('none');
      return;
    }
    const sans = data.sans.slice(0, data.ply);
    const key = `${sans.join(' ')}|${settings.liveDepth}`;
    if (key === lastKey) {
      render(mode);
      return;
    }
    lastKey = key;
    render(mode);
    setStatus('分析中…');
    const slow = setTimeout(() => {
      if (key === lastKey) setStatus('引擎很久沒有回應。如果一直沒有結果，請到 chrome://extensions 重新載入插件。', 'crb-warn');
    }, 30000);
    let res;
    try {
      res = await chrome.runtime.sendMessage({ type: 'live', sans, depth: settings.liveDepth });
    } catch (e) {
      setStatus(chrome.runtime?.id ? '引擎連線失敗，請重新整理頁面' : '插件剛更新過，請重新整理這個頁面（F5）', 'crb-warn');
      return;
    } finally {
      clearTimeout(slow);
    }
    if (!res || res.stale || key !== lastKey) return;
    if (res.error) {
      setStatus(`引擎錯誤：${res.error}`, 'crb-warn');
      return;
    }
    // 回應抵達前若已進入真人對局，就丟棄結果。
    const nowMode = pageMode();
    if (nowMode !== 'analysis' && nowMode !== 'review') return render(nowMode);
    lastResult = res;
    render(nowMode);
  }

  // ---------- 賽後預先分析 ----------

  let liveSans = null; // 進行中的對局最後讀到的著法（只用來判斷是不是剛結束，不分析）
  let prep = null; // { key, sans, count, total, done }

  function renderReportButton() {
    const btn = panel?.querySelector('.crb-report');
    if (!btn) return;
    if (prep && !prep.done) btn.textContent = `賽後復盤（準備中 ${Math.round((prep.count / prep.total) * 100) || 0}%）`;
    else if (prep?.done) btn.textContent = '賽後復盤（已就緒）';
    else btn.textContent = '賽後復盤';
  }

  // 對局結束時就在背景先跑完整盤分析，點進復盤頁時不用再等。
  async function prepareReview(sans) {
    if (sans.length < 2) return;
    const key = preKey(sans, settings.reportDepth);
    if (prep?.key === key) return;
    prep = { key, sans, count: 0, total: sans.length + 1, done: false };
    const cur = (await chrome.storage.local.get(key))[key];
    if (cur) Object.assign(prep, { count: cur.count, done: cur.done });
    renderReportButton();
    if (!prep.done) chrome.runtime.sendMessage({ type: 'prepare', key, sans, depth: settings.reportDepth }).catch(() => {});
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !prep || !changes[prep.key]) return;
    const v = changes[prep.key].newValue;
    if (!v) return;
    prep.count = v.count;
    prep.done = v.done;
    renderReportButton();
  });

  async function openReport() {
    const mode = pageMode();
    if (mode === 'blocked') return;
    const data = readMoves();
    if (!data || !data.sans.length) {
      setStatus('找不到著法列表', 'crb-warn');
      return;
    }
    const game = {
      ...readPlayers(),
      result: readResult(),
      sans: data.sans,
      url: location.href,
      date: new Date().toISOString(),
    };
    const res = await chrome.runtime.sendMessage({ type: 'open-report', game });
    if (res?.error) setStatus(`無法開啟賽後復盤：${res.error}`, 'crb-warn');
  }

  let timer = null;
  let waitingSince = 0;
  // 頁面安靜 0.2 秒後更新；頁面一直在變動（時鐘、chess.com 自己的分析）時，最多等 1 秒也要更新
  const schedule = () => {
    clearTimeout(timer);
    waitingSince ||= Date.now();
    const wait = Math.max(0, Math.min(200, waitingSince + 1000 - Date.now()));
    timer = setTimeout(() => {
      waitingSince = 0;
      update();
    }, wait);
  };

  chrome.storage.sync.get(DEFAULTS).then((s) => {
    settings = { ...DEFAULTS, ...s };
    // 忽略面板與箭頭自己造成的變動，避免無限重繪。
    const own = (n) => n.nodeType === 1 && (n.id === 'crb-panel' || n.id === 'crb-arrow' || n.closest?.('#crb-panel, #crb-arrow'));
    const observer = new MutationObserver((records) => {
      // 舊版（插件已更新或已移除）就停止，不再動頁面
      if (!alive()) {
        observer.disconnect();
        if (document.documentElement.dataset.crbInstance === INSTANCE) setStatus('插件剛更新過，請重新整理這個頁面（F5）', 'crb-warn');
        return;
      }
      if (records.every((r) => own(r.target) || [...r.addedNodes, ...r.removedNodes].some(own))) return;
      schedule();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    schedule();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue;
    if (Object.keys(changes).every((k) => k === 'panelScale')) {
      if (panel) applyScale();
      return;
    }
    lastKey = '';
    schedule();
  });
})();
