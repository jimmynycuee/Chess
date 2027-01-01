// 對局紀錄的儲存：空間有限（插件約 10MB），所以只留最近的對局，滿了就先刪最舊的。
const KEEP_GAMES = 60;

const openedAt = (key, game) => game?.openedAt || Number(key.slice(5)) || Date.parse(game?.date) || 0;

// 所有對局的鍵，最舊的在前面
async function gameKeys(except) {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('game:') && !except.includes(k))
    .sort((a, b) => openedAt(a, all[a]) - openedAt(b, all[b]));
}

// 寫入；空間不夠時刪掉最舊的幾盤再試，沒有東西可刪了才丟出錯誤。
export async function setWithRoom(obj) {
  for (;;) {
    try {
      return await chrome.storage.local.set(obj);
    } catch (e) {
      const old = (await gameKeys(Object.keys(obj))).slice(0, 5);
      if (!old.length) throw e;
      await chrome.storage.local.remove(old);
    }
  }
}

export async function pruneGames(currentKey) {
  const keys = await gameKeys([currentKey]);
  const drop = keys.slice(0, Math.max(0, keys.length - (KEEP_GAMES - 1)));
  if (drop.length) await chrome.storage.local.remove(drop);
}

// 同一盤棋（雙方與著法都相同）固定用同一個鍵，重複打開不會多存一份。
export function gameKey({ white, black, sans }) {
  let h = 5381;
  const str = [white, black, ...sans].join(' ');
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return `game:g${(h >>> 0).toString(36)}-${sans.length}`;
}
