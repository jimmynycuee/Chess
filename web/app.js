// 手機網頁版首頁：從 chess.com 公開 API 抓最近的對局，選一盤後打開賽後復盤頁。
import { Chess } from '../vendor/chess.js?v=20270101b';

const $ = (sel) => document.querySelector(sel);
const API = 'https://api.chess.com/pub/player';
const MAX_GAMES = 40;
const store = chrome.storage.local;

const params = new URLSearchParams(location.search);
let user = (await store.get('webUser')).webUser || '';
let lastOpened = (await store.get('webLastOpened')).webLastOpened || '';
let lastNewest = (await store.get('webLastNewest')).webLastNewest || ''; // 上次看到的最新一盤，只有更新的才自動打開

$('#shortcut-url').textContent = `${new URL('./', location.href).href}?url=`;

function setStatus(text, kind = '') {
  const el = $('#status');
  el.hidden = !text;
  el.textContent = text || '';
  el.className = `status ${kind}`;
}

async function getJson(url) {
  const res = await fetch(url);
  if (res.status === 404) throw new Error('找不到這個帳號');
  if (!res.ok) throw new Error(`chess.com 回應錯誤（${res.status}）`);
  return res.json();
}

// 最近幾個月的對局，最新的在前面
async function recentGames(months = 2) {
  const { archives = [] } = await getJson(`${API}/${encodeURIComponent(user)}/games/archives`);
  const games = [];
  for (const url of archives.slice(-months).reverse()) {
    const { games: g = [] } = await getJson(url);
    games.push(...g.reverse());
  }
  return games.filter((g) => g.rules === 'chess' && g.pgn);
}

const gameId = (url) => url?.match(/\/game\/(?:live|daily)\/(\d+)/)?.[1] || url?.match(/(\d{6,})/)?.[1] || null;

function outcome(g) {
  const mine = g.white.username.toLowerCase() === user.toLowerCase() ? g.white : g.black;
  if (mine.result === 'win') return { text: 'W', cls: 'win' };
  if (['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(mine.result)) {
    return { text: 'D', cls: 'draw' };
  }
  return { text: 'L', cls: 'loss' };
}

const TIME_CLASS = { bullet: 'Bullet', blitz: 'Blitz', rapid: 'Rapid', daily: 'Daily' };

function renderGames(games) {
  $('#games-section').hidden = false;
  $('#games').innerHTML = '';
  for (const g of games.slice(0, MAX_GAMES)) {
    const meWhite = g.white.username.toLowerCase() === user.toLowerCase();
    const opp = meWhite ? g.black : g.white;
    const o = outcome(g);
    const li = document.createElement('li');
    li.innerHTML = `
      <span class="result ${o.cls}">${o.text}</span>
      <span class="who"><b></b><span class="muted small"></span></span>
      <span class="when muted small"></span>`;
    li.querySelector('b').textContent = `vs ${opp.username}`;
    li.querySelector('.who .muted').textContent = `${meWhite ? '執白' : '執黑'}・${TIME_CLASS[g.time_class] || g.time_class}・對手 ${opp.rating}`;
    li.querySelector('.when').textContent = new Date(g.end_time * 1000).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    if (g.url === lastOpened) li.classList.add('seen');
    li.addEventListener('click', () => openGame(g));
    $('#games').append(li);
  }
}

// 從自訂局面開始的對局，PGN 會附上起始 FEN；一般對局回傳 null
function customStart(pgn) {
  const fen = pgn.match(/\[FEN "([^"]+)"\]/)?.[1];
  return fen && fen.split(' ')[0] !== new Chess().fen().split(' ')[0] ? fen : null;
}

// 轉成復盤頁用的格式後打開；同一盤之前分析過就直接沿用
async function openGame(g) {
  const key = `game:${gameId(g.url) || g.end_time}`;
  const existing = (await store.get(key))[key];
  const custom = customStart(g.pgn);
  if (custom?.split(' ')[1] === 'b') {
    setStatus('這盤是從自訂局面開始、而且黑方先走，目前還不支援分析。', 'error');
    scrollTo({ top: 0 });
    return;
  }
  let game = existing;
  // 以前把自訂局面當成一般開局存下來的紀錄，要重新分析
  if (!game || (custom && !game.startFen)) {
    const chess = new Chess();
    chess.loadPgn(g.pgn);
    const result = g.white.result === 'win' ? '1-0' : g.black.result === 'win' ? '0-1' : '½-½';
    game = {
      white: g.white.username,
      black: g.black.username,
      me: g.white.username.toLowerCase() === user.toLowerCase() ? 'w' : 'b',
      result,
      sans: chess.history(),
      ...(custom ? { startFen: custom } : {}),
      url: g.url,
      date: new Date(g.end_time * 1000).toISOString(),
    };
  }
  game.openedAt = Date.now();
  await store.set({ [key]: game, webLastOpened: g.url });
  location.href = `../src/report.html?id=${encodeURIComponent(key)}`;
}

// ---------- 個人資料：頭像、名稱、國家、各時制 Elo 與勝率 ----------
let regionNames = null;
try {
  regionNames = new Intl.DisplayNames(['zh-TW'], { type: 'region' });
} catch {
  // 舊瀏覽器就直接顯示國家代碼
}
const countryName = (url) => {
  const code = url?.split('/').pop();
  if (!code) return '';
  try {
    return regionNames?.of(code) || code;
  } catch {
    return code; // chess.com 自訂的代碼（例如 XX）
  }
};

const RATING_KINDS = [
  ['chess_rapid', 'Rapid'],
  ['chess_blitz', 'Blitz'],
  ['chess_bullet', 'Bullet'],
  ['chess_daily', 'Daily'],
];

async function loadProfile() {
  const u = encodeURIComponent(user);
  const [p, stats] = await Promise.all([
    getJson(`${API}/${u}`),
    getJson(`${API}/${u}/stats`).catch(() => ({})),
  ]);
  $('#profile').hidden = false;
  const name = p.username || user;
  $('#pf-user').textContent = name;
  $('#pf-initial').textContent = name[0]?.toUpperCase() || '?';
  const img = $('#pf-img');
  if (p.avatar) {
    img.src = p.avatar;
    img.hidden = false;
    img.onerror = () => (img.hidden = true);
  } else img.hidden = true;
  $('#pf-title').hidden = !p.title;
  $('#pf-title').textContent = p.title || '';
  // 名字和國家放同一行就好，其他資料（加入時間、追蹤者）省略，畫面比較乾淨
  $('#pf-meta').textContent = [p.name, countryName(p.country)].filter(Boolean).join('・');

  const rows = RATING_KINDS.filter(([key]) => stats[key]?.last);
  const box = $('#pf-ratings');
  box.innerHTML = '';
  for (const [key, label] of rows) {
    const s = stats[key];
    const { win = 0, loss = 0, draw = 0 } = s.record || {};
    const total = win + loss + draw;
    const el = document.createElement('div');
    el.className = 'pf-row';
    el.innerHTML = `
      <div class="pf-cell"><span class="pf-k">ELO</span><b class="pf-v"></b><span class="pf-sub"></span></div>
      <div class="pf-cell"><span class="pf-k">勝率</span><b class="pf-v accent"></b><span class="pf-sub"></span></div>
      <div class="pf-cell"><span class="pf-k">戰績</span><b class="pf-v pf-wld"><i class="w"></i> <i class="l"></i> <i class="d"></i></b><span class="pf-sub">W・L・D</span></div>`;
    const [elo, rate] = el.querySelectorAll('.pf-cell');
    if (rows.length > 1) elo.querySelector('.pf-k').textContent = `ELO・${label}`;
    elo.querySelector('.pf-v').textContent = s.last.rating;
    elo.querySelector('.pf-sub').textContent = s.best ? `最高 ${s.best.rating}` : '';
    rate.querySelector('.pf-v').textContent = total ? `${Math.round((win / total) * 100)}%` : '—';
    rate.querySelector('.pf-sub').textContent = `${total} 盤`;
    el.querySelector('.w').textContent = win;
    el.querySelector('.l').textContent = loss;
    el.querySelector('.d').textContent = draw;
    box.append(el);
  }
  box.hidden = !rows.length;
}

async function load({ autoOpen = true } = {}) {
  setStatus('正在讀取你的對局…');
  const profile = loadProfile().catch(() => {
    $('#profile').hidden = true; // 個人資料讀不到不影響對局列表
  });
  let games;
  try {
    games = await recentGames(params.get('url') ? 3 : 2);
  } catch (e) {
    setStatus(`${e.message}。請確認帳號，或稍後再試。`, 'error');
    $('#user-form').hidden = false;
    return;
  }
  if (!games.length) {
    setStatus('最近兩個月沒有找到對局。', 'error');
    return;
  }
  renderGames(games);
  const newest = games[0].url;
  const isNew = newest !== lastNewest && newest !== lastOpened;
  lastNewest = newest;
  await store.set({ webLastNewest: newest });

  // 從 chess.com App 分享過來的那一盤
  const shared = gameId(params.get('url'));
  if (shared) {
    history.replaceState(null, '', location.pathname);
    const g = games.find((x) => gameId(x.url) === shared);
    if (g) return openGame(g);
    setStatus('還找不到你分享的那盤棋：chess.com 的公開資料可能還沒更新，過幾分鐘再試一次。', 'error');
    return;
  }

  // 有新下完的對局就自動打開
  if (autoOpen && isNew) {
    setStatus(`正在打開最新一盤：vs ${games[0].white.username.toLowerCase() === user.toLowerCase() ? games[0].black.username : games[0].white.username}…`);
    return openGame(games[0]);
  }
  setStatus('');
}

$('#user-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  user = $('#user-input').value.trim();
  if (!user) return;
  $('#profile').hidden = true;
  $('#games-section').hidden = true;
  await store.set({ webUser: user });
  $('#user-form').hidden = true;
  $('#change-user').hidden = false;
  load();
});
$('#change-user').addEventListener('click', () => {
  $('#user-form').hidden = false;
  $('#user-input').value = user;
  $('#user-input').focus();
});
$('#refresh').addEventListener('click', () => load({ autoOpen: false }));

if (user) {
  $('#change-user').hidden = false;
  load();
} else {
  $('#user-form').hidden = false;
}
