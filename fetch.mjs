// Brawl Stars → data.json (GitHub Actions で 30 分おきに実行)
// キーは Secret「BS_TOKEN」から読む。キーは登録 IP 45.79.218.79（RoyaleAPI プロキシ）で発行すること。
import fs from "node:fs";

const TAG = "2CRU9YU9UC";
const BASE = "https://bsproxy.royaleapi.dev/v1";
const OUT = "data.json";

const TIERS = ["ブロンズ", "シルバー", "ゴールド", "ダイヤモンド", "ミシック", "レジェンダリー", "マスター"];
const ROMAN = ["I", "II", "III"];
function rankName(n) {
  if (!Number.isFinite(n) || n < 1) return null;
  if (n >= 22) return "プロ";
  return TIERS[Math.floor((n - 1) / 3)] + " " + ROMAN[(n - 1) % 3];
}

async function get(path) {
  const r = await fetch(BASE + path, { headers: { Authorization: "Bearer " + process.env.BS_TOKEN } });
  if (!r.ok) throw new Error("HTTP " + r.status + " for " + path.split("/")[1] + ": " + (await r.text()).slice(0, 200));
  return r.json();
}

function me(battle) {
  const all = [...(battle.players || []), ...((battle.teams || []).flat())];
  return all.find(p => (p.tag || "").replace("#", "") === TAG);
}

function outcome(item) {
  const b = item.battle || {};
  if (b.result === "victory") return "W";
  if (b.result === "defeat") return "L";
  if (b.result === "draw") return "D";
  if (Number.isFinite(b.rank)) {
    const duo = /duo/i.test(item.event?.mode || b.mode || "");
    return b.rank <= (duo ? 2 : 4) ? "W" : "L";
  }
  return null;
}

if (!process.env.BS_TOKEN) {
  console.error("Secret BS_TOKEN がありません");
  process.exit(1);
}

const old = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { return {}; } })();
const player = await get("/players/%23" + TAG);
const log = await get("/players/%23" + TAG + "/battlelog");
const items = (log.items || []).slice(0, 20); // 直近20戦

const results = [];
let rw = 0, rl = 0, rankN = old.rank?.n ?? null, rankAt = old.rank?.at ?? null;
for (const it of items) {
  const o = outcome(it);
  if (o) results.push(o);
  const b = it.battle || {};
  // 通常のトロフィー戦は type "ranked"、ガチバトルは "soloRanked" / "teamRanked"
  if (/^(solo|team)Ranked$/i.test(b.type || "")) {
    if (o === "W") rw++;
    if (o === "L") rl++;
    const p = me(b);
    const n = p?.brawler?.trophies ?? p?.brawlers?.[0]?.trophies;
    const at = Date.parse((it.battleTime || "").replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d).*$/, "$1-$2-$3T$4:$5:$6Z"));
    if (Number.isFinite(n) && (rankAt == null || at > rankAt)) { rankN = n; rankAt = at; }
  }
}

const now = Date.now();
const history = Array.isArray(old.history) ? old.history.slice() : [];
const lastV = history.length ? history[history.length - 1].v : null;
if (lastV !== player.trophies) history.push({ t: now, v: player.trophies });

// ガチバトル: プロフィールの rankedRank / rankedElo を優先（なければ対戦記録から）
const rk = (n, en, elo) => (Number.isFinite(n) && n > 0 ? { n, name: rankName(n) || en || null, elo: Number.isFinite(elo) ? elo : null } : null);
const nowRank = rk(player.rankedRank, player.rankedRankName, player.rankedElo);
if (nowRank) { rankN = nowRank.n; rankAt = now; }
const eloHistory = Array.isArray(old.eloHistory) ? old.eloHistory.slice() : [];
if (nowRank?.elo != null) {
  const season = player.rankedSeasonId ?? null, last = eloHistory[eloHistory.length - 1];
  if (!last || last.v !== nowRank.elo || last.s !== season) eloHistory.push({ t: now, v: nowRank.elo, s: season });
}

// ブロウラー別: 自分が使ったブロウラーの勝率（上位3）と、相手にいたブロウラーごとの自分の勝率（下位3）
const titleCase = n => String(n || "").toLowerCase().replace(/(^|[\s.\-])([a-z])/g, (m, p, c) => p + c.toUpperCase());
const isMe = p => (p?.tag || "").replace("#", "") === TAG;
const mine = {}, foes = {};
const add = (map, name, o) => { if (!name) return; const k = titleCase(name); map[k] ??= { name: k, w: 0, l: 0 }; if (o === "W") map[k].w++; else map[k].l++; };
for (const it of items) {
  const o = outcome(it);
  if (o !== "W" && o !== "L") continue;   // 引き分けは数えない
  const b = it.battle || {};
  const p = me(b);
  add(mine, p?.brawler?.name ?? p?.brawlers?.[0]?.name, o);
  const others = b.teams ? b.teams.filter(t => !t.some(isMe)).flat() : (b.players || []).filter(x => !isMe(x));
  for (const n of new Set(others.map(x => x?.brawler?.name ?? x?.brawlers?.[0]?.name).filter(Boolean))) add(foes, n, o);
}
// 並びは試合数で補正した勝率 (勝+1)/(試合+2) で決める（1戦だけの100%が上に来すぎないように）。表示は実際の勝率
const score = x => (x.w + 1) / (x.w + x.l + 2);
const pick = (map, dir) => Object.values(map)
  .sort((a, b) => dir * (score(b) - score(a)) || (b.w + b.l) - (a.w + a.l) || a.name.localeCompare(b.name))
  .slice(0, 3);

const data = {
  status: "ok",
  updated: now,
  name: player.name,
  trophies: player.trophies,
  highestTrophies: player.highestTrophies,
  rank: rankN == null ? null : { n: rankN, name: rankName(rankN), elo: nowRank?.elo ?? null, at: rankAt },
  seasonBest: rk(player.highestSeasonRankedRank, player.highestSeasonRankedRankName, player.highestSeasonRankedElo),
  allTimeBest: rk(player.highestAllTimeRankedRank, player.highestAllTimeRankedRankName, player.highestAllTimeRankedElo),
  season: player.rankedSeasonId ?? null,
  eloHistory: eloHistory.slice(-40),
  recent: { wins: results.filter(x => x === "W").length, losses: results.filter(x => x === "L").length, last: results.slice(0, 20) },
  ranked: { wins: rw, losses: rl },
  history: history.slice(-40),
  brawlers: { best: pick(mine, 1), worstVs: pick(foes, -1) },
};
fs.writeFileSync(OUT, JSON.stringify(data) + "\n");
if (process.env.DEBUG_DUMP) {
  const top = Object.fromEntries(Object.entries(player).filter(([, v]) => !Array.isArray(v)));
  const rankedItem = items.find(it => /^(solo|team)Ranked$/i.test(it.battle?.type || ""));
  fs.writeFileSync("debug.json", JSON.stringify({ playerTop: top, rankedItem, types: [...new Set(items.map(it => it.battle?.type))] }, null, 1) + "\n");
}
console.log("ok", data.trophies, data.rank?.name, data.recent.wins + "-" + data.recent.losses);
