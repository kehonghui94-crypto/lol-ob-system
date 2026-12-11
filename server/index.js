const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { DataDragonService } = require('./ddragon');
const { CnLeagueConnector } = require('./cnConnector');
const { BroadcastSimulator } = require('./simulator');
const { parseRoflFile } = require('./roflParser');

const PORT = Number(process.env.PORT || 3500);
const SERVER_BOOT_ID = String(Date.now());
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CONFIG_DIR = path.join(__dirname, '..', 'config');
const USER_SETTINGS_FILE = path.join(CONFIG_DIR, 'user-settings.json');
const CDN_CACHE_DIR = path.join(__dirname, '.cache', 'cdn');
const inflightCdnDownloads = new Map();
const cdnHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 24 });

function downloadBufferVerified(targetUrl, retries = 3) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const req = https.get(targetUrl, { agent: cdnHttpsAgent, timeout: 10000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return downloadBufferVerified(res.headers.location, left).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          if (left > 1) return setTimeout(() => attempt(left - 1), 250);
          return reject(new Error(`CDN HTTP ${res.statusCode}`));
        }
        const expectedLen = Number(res.headers['content-length'] || 0);
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          // 严防国内网络半截断图（如阿卡丽立绘只加载一半）：校验 Content-Length 与文件完整性
          if (buf.length < 128 || (expectedLen > 0 && buf.length < expectedLen)) {
            if (left > 1) return setTimeout(() => attempt(left - 1), 300);
            return reject(new Error(`Truncated image ${buf.length}/${expectedLen}`));
          }
          resolve({ buf, contentType: res.headers['content-type'] || 'image/jpeg' });
        });
        res.on('error', () => {
          if (left > 1) return setTimeout(() => attempt(left - 1), 300);
          reject(new Error('Stream error'));
        });
      });
      req.on('error', (err) => {
        if (left > 1) return setTimeout(() => attempt(left - 1), 300);
        reject(err);
      });
      req.on('timeout', () => {
        req.destroy(new Error('Timeout'));
      });
    };
    attempt(retries);
  });
}

// 经历过重做 / VGU / ASU 视觉升级的英雄列表：腾讯旧 act/img 路径仍可能残留老原画，强制走 Riot 官方最新原画并启动预热到本地缓存
const REWORKED_DDRAGON_ONLY = new Set([
  'fiddlesticks',
  'jax',
  'shyvana',
  'xinzhao',
  'syndra',
  'viktor',
  'leblanc',
  'teemo',
  'leesin',
  'skarner',
  'ahri',
  'caitlyn'
]);

function normalizeReworkedDdragonId(rawId) {
  // 稻草人历史特例：Riot CDN 上 FiddleSticks_0.jpg (大写 S) 才是新版重做原画，小写 s 是旧版绿眼稻草人
  if (String(rawId || '').toLowerCase() === 'fiddlesticks') return 'FiddleSticks';
  return rawId;
}

function resolveChinaCdnCandidates(rawTarget) {
  const candidates = [];
  // 1. 英雄原画 (splash): 常规英雄优先走腾讯国服 CDN (~120ms)，重做英雄强制走 Riot 最新原画并本地永久缓存
  const mSplash = rawTarget.match(/\/cdn\/img\/champion\/splash\/([^/]+)_0\.jpg$/i);
  if (mSplash) {
    const rawId = mSplash[1];
    const lowerId = rawId.toLowerCase();
    const champ = ddragon.resolveChampion(rawId);
    const fixedId = normalizeReworkedDdragonId(rawId);
    const fixedDdragonUrl = `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${fixedId}_0.jpg`;

    if (REWORKED_DDRAGON_ONLY.has(lowerId)) {
      candidates.push({ url: fixedDdragonUrl, minBytes: 5000 });
      if (champ && champ.key) {
        candidates.push({ url: `https://game.gtimg.cn/images/lol/act/img/skin/big${champ.key}000.jpg`, minBytes: 5000 });
      }
      return candidates;
    }
    if (champ && champ.key) {
      candidates.push({
        url: `https://game.gtimg.cn/images/lol/act/img/skin/big${champ.key}000.jpg`,
        minBytes: 40000
      });
    }
    candidates.push({ url: fixedDdragonUrl, minBytes: 5000 });
    return candidates;
  }

  // 2. 英雄竖版加载卡图 (loading): 常规英雄走腾讯国服 CDN (~60ms)，重做英雄强制走 Riot 最新竖卡
  const mLoading = rawTarget.match(/\/cdn\/img\/champion\/loading\/([^/]+)_0\.jpg$/i);
  if (mLoading) {
    const rawId = mLoading[1];
    const lowerId = rawId.toLowerCase();
    const champ = ddragon.resolveChampion(rawId);
    const fixedId = normalizeReworkedDdragonId(rawId);
    const fixedDdragonUrl = `https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${fixedId}_0.jpg`;

    if (REWORKED_DDRAGON_ONLY.has(lowerId)) {
      candidates.push({ url: fixedDdragonUrl, minBytes: 4000 });
      if (champ && champ.key) {
        candidates.push({ url: `https://game.gtimg.cn/images/lol/act/img/skinloading/${champ.key}000.jpg`, minBytes: 4000 });
      }
      return candidates;
    }
    if (champ && champ.key) {
      candidates.push({
        url: `https://game.gtimg.cn/images/lol/act/img/skinloading/${champ.key}000.jpg`,
        minBytes: 8000
      });
    }
    candidates.push({ url: fixedDdragonUrl, minBytes: 4000 });
    return candidates;
  }

  // 3. 英雄方形头像 (square): 全部优先走腾讯国服 CDN (~35ms 100% 稳定)，ddragon 作为兜底，彻底杜绝破图
  const mSquare = rawTarget.match(/\/cdn\/[^/]+\/img\/champion\/([^/]+)\.png$/i);
  if (mSquare) {
    const rawId = mSquare[1];
    candidates.push({
      url: `https://game.gtimg.cn/images/lol/act/img/champion/${rawId}.png`,
      minBytes: 1000
    });
    candidates.push({ url: rawTarget, minBytes: 1000 });
    return candidates;
  }

  candidates.push({ url: rawTarget, minBytes: 128 });
  return candidates;
}

async function fetchFastestVerified(rawTarget) {
  const candidates = resolveChinaCdnCandidates(rawTarget);
  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const { url, minBytes } = candidates[i];
    try {
      const res = await downloadBufferVerified(url, i === 0 ? 1 : 2);
      if (res.buf.length >= minBytes) {
        return res;
      }
      lastErr = new Error(`Image too small (${res.buf.length} < ${minBytes})`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('All CDN candidates failed');
}

function getOrFetchCdnBuffer(rawTarget) {
  if (!fs.existsSync(CDN_CACHE_DIR)) fs.mkdirSync(CDN_CACHE_DIR, { recursive: true });
  const ext = path.extname(new URL(rawTarget).pathname).toLowerCase() || '.png';
  const hash = crypto.createHash('md5').update(`v4:${rawTarget}`).digest('hex');
  const cachePath = path.join(CDN_CACHE_DIR, `${hash}${ext}`);
  const mime = MIME_TYPES[ext] || 'image/png';

  if (fs.existsSync(cachePath)) {
    const st = fs.statSync(cachePath);
    if (st.size > 128) {
      return Promise.resolve({ cachePath, mime, fromDisk: true });
    }
  }

  let task = inflightCdnDownloads.get(cachePath);
  if (!task) {
    task = fetchFastestVerified(rawTarget)
      .then(({ buf }) => {
        const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, buf);
        try {
          fs.renameSync(tmpPath, cachePath);
        } catch (_) {
          try { fs.unlinkSync(tmpPath); } catch (__) {}
        }
        return buf;
      })
      .finally(() => {
        inflightCdnDownloads.delete(cachePath);
      });
    inflightCdnDownloads.set(cachePath, task);
  }
  return task.then((buf) => ({ buf, mime, fromDisk: false }));
}

function warmChampionAssets(champId) {
  if (!champId) return;
  const urls = [
    `https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${champId}_0.jpg`,
    `https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${champId}_0.jpg`
  ];
  for (const u of urls) {
    getOrFetchCdnBuffer(u).catch(() => {});
  }
}

async function handleCdnProxy(req, res, parsedUrl) {
  const rawTarget = parsedUrl.searchParams.get('url') || '';
  if (!rawTarget.startsWith('https://ddragon.leagueoflegends.com/')) {
    res.writeHead(400);
    return res.end('Invalid CDN url');
  }
  try {
    const result = await getOrFetchCdnBuffer(rawTarget);
    res.writeHead(200, {
      'Content-Type': result.mime,
      'Cache-Control': 'public, max-age=604800, immutable'
    });
    if (result.fromDisk) {
      return fs.createReadStream(result.cachePath).pipe(res);
    }
    res.end(result.buf);
  } catch (_) {
    res.writeHead(502);
    res.end('Image fetch failed');
  }
}

// 标准职业赛事 20 步 BP 顺序表
const PRO_20_STEPS = [
  { type: 'ban', side: 'blue', index: 0, label: 'BLUE BAN 1' },
  { type: 'ban', side: 'red', index: 0, label: 'RED BAN 1' },
  { type: 'ban', side: 'blue', index: 1, label: 'BLUE BAN 2' },
  { type: 'ban', side: 'red', index: 1, label: 'RED BAN 2' },
  { type: 'ban', side: 'blue', index: 2, label: 'BLUE BAN 3' },
  { type: 'ban', side: 'red', index: 2, label: 'RED BAN 3' },
  { type: 'pick', side: 'blue', index: 0, label: 'BLUE PICK 1' },
  { type: 'pick', side: 'red', index: 0, label: 'RED PICK 1' },
  { type: 'pick', side: 'red', index: 1, label: 'RED PICK 2' },
  { type: 'pick', side: 'blue', index: 1, label: 'BLUE PICK 2' },
  { type: 'pick', side: 'blue', index: 2, label: 'BLUE PICK 3' },
  { type: 'pick', side: 'red', index: 2, label: 'RED PICK 3' },
  { type: 'ban', side: 'red', index: 3, label: 'RED BAN 4' },
  { type: 'ban', side: 'blue', index: 3, label: 'BLUE BAN 4' },
  { type: 'ban', side: 'red', index: 4, label: 'RED BAN 5' },
  { type: 'ban', side: 'blue', index: 4, label: 'BLUE BAN 5' },
  { type: 'pick', side: 'red', index: 3, label: 'RED PICK 4' },
  { type: 'pick', side: 'blue', index: 3, label: 'BLUE PICK 4' },
  { type: 'pick', side: 'blue', index: 4, label: 'BLUE PICK 5' },
  { type: 'pick', side: 'red', index: 4, label: 'RED PICK 5' }
];

const ddragon = new DataDragonService();

function createInitialState() {
  return {
    bootId: SERVER_BOOT_ID,
    ddragonVersion: ddragon.version,
    activeScene: 'bp',
    obsTransparent: false,
    // 个性化视觉与品牌配置 (自动持久化保存至 config/user-settings.json)
    theme: {
      brandMark: 'S16',
      brandTitle: 'PRO SERIES',
      brandLogoUrl: '',
      showBrandLogo: true,
      blueColor: '#1d8cff',
      redColor: '#e62b38',
      panelOpacity: 0.93,
      showCoaches: true,
      bpUpperMode: 'splash', // 'splash' (无边框沉浸英雄主视觉+红蓝分路无畏池) | 'tactical' (对阵战术看板) | 'transparent' (OBS上半屏纯透明)
      obTopScale: 100,
      obBottomScale: 100,
      obBottomOffset: 0 // 0px=贴底覆盖原生面板; 96px=回放模式避让底部时间轴控制条
    },
    obOptions: {
      showTopScorebug: true,
      showObjectives: false,
      showBottomDock: true,
      showCornerStageTag: false,
      showRunesMode: 'auto', // 'auto' (开局 0:00~0:55 兵线上线前嵌于底部6格展示符文，丝滑切回装备栏) | 'show' (展示) | 'hide' (隐藏)
      showLiveFeed: true, // 右上实时击杀与中立资源播报 + 顶栏大型资源横幅
      showItemAlerts: true, // 左侧关键成装完成实时播报 + 装备格扫光
      centerMetric: 'goldDiff', // 'goldDiff' | 'csDiff'
      showGoldGraph: false,
      showDamagePanel: false
    },
    tournament: {
      title: 'SWISS ROUND 3 (1-1)',
      subtitle: 'CUSTOM TOURNAMENT BROADCAST',
      patch: 'PATCH 26.20',
      format: 'BO5', // 'BO1' | 'BO3' | 'BO5'
      gameNumber: 1,
      fearlessEnabled: true
    },
    teams: {
      blue: {
        tag: 'IG',
        name: 'INVICTUS GAMING',
        region: 'LPL #4',
        score: 1,
        coach: 'KEZMAN',
        logoText: 'IG',
        logoUrl: '',
        players: ['TheShy', 'Wei', 'Rookie', 'JiaQi', 'Meiko']
      },
      red: {
        tag: 'HLE',
        name: 'HANWHA LIFE',
        region: 'LCK #2',
        score: 1,
        coach: 'HOMME',
        logoText: 'HLE',
        logoUrl: '',
        players: ['Zeus', 'Kanavi', 'Zeka', 'Gumayusi', 'Delight']
      }
    },
    fearlessGames: [
      {
        game: 1,
        blue: ['Jax', 'Vi', 'Yone', 'Ashe', 'Braum'],
        red: ['Gnar', 'Sejuani', 'Sylas', 'Jhin', 'Leona']
      },
      {
        game: 2,
        blue: ['Rumble', 'Skarner', 'Syndra', 'Kalista', 'Renata'],
        red: ['Ornn', 'Nocturne', 'Orianna', 'Varus', 'Rell']
      }
    ],
    draft: {
      phase: '1ST PICK',
      activeSide: 'blue',
      stepIndex: 19,
      timer: 24,
      maxTimer: 30,
      manualCountdownActive: false,
      blueBans: [
        { championId: 'Jayce', championName: '杰斯', completed: true, active: false },
        { championId: 'Cassiopeia', championName: '卡西奥佩娅', completed: true, active: false },
        { championId: 'Jhin', championName: '烬', completed: true, active: false },
        { championId: 'Galio', championName: '加里奥', completed: true, active: false },
        { championId: 'Vi', championName: '蔚', completed: true, active: false }
      ],
      redBans: [
        { championId: 'Aurora', championName: '阿萝拉', completed: true, active: false },
        { championId: 'Rumble', championName: '兰博', completed: true, active: false },
        { championId: 'Ambessa', championName: '安蓓萨', completed: true, active: false },
        { championId: 'Varus', championName: '韦鲁斯', completed: true, active: false },
        { championId: 'Syndra', championName: '辛德拉', completed: true, active: false }
      ],
      bluePicks: [
        { role: 'TOP', summonerName: 'TheShy', championId: 'Kled', championName: '克烈', championTitle: '暴怒骑士', locked: true, active: false, spells: ['SummonerFlash', 'SummonerTeleport'] },
        { role: 'JGL', summonerName: 'Wei', championId: 'Nocturne', championName: '魔腾', championTitle: '永恒梦魇', locked: true, active: false, spells: ['SummonerFlash', 'SummonerSmite'] },
        { role: 'MID', summonerName: 'Rookie', championId: 'Annie', championName: '安妮', championTitle: '黑暗之女', locked: true, active: false, spells: ['SummonerFlash', 'SummonerTeleport'] },
        { role: 'BOT', summonerName: 'JiaQi', championId: 'Kaisa', championName: '卡莎', championTitle: '虚空之女', locked: true, active: false, spells: ['SummonerFlash', 'SummonerBarrier'] },
        { role: 'SUP', summonerName: 'Meiko', championId: 'Lulu', championName: '璐璐', championTitle: '仙灵女巫', locked: false, active: true, spells: ['SummonerFlash', 'SummonerHeal'] }
      ],
      redPicks: [
        { role: 'TOP', summonerName: 'Zeus', championId: 'Olaf', championName: '奥拉夫', championTitle: '狂战士', locked: true, active: false, spells: ['SummonerFlash', 'SummonerTeleport'] },
        { role: 'JGL', summonerName: 'Kanavi', championId: 'Qiyana', championName: '奇亚娜', championTitle: '元素女皇', locked: true, active: false, spells: ['SummonerFlash', 'SummonerSmite'] },
        { role: 'MID', summonerName: 'Zeka', championId: 'Lissandra', championName: '丽桑卓', championTitle: '冰霜女巫', locked: true, active: false, spells: ['SummonerFlash', 'SummonerTeleport'] },
        { role: 'BOT', summonerName: 'Gumayusi', championId: 'Kalista', championName: '卡莉丝塔', championTitle: '复仇之矛', locked: true, active: false, spells: ['SummonerFlash', 'SummonerBarrier'] },
        { role: 'SUP', summonerName: 'Delight', championId: 'Renata', championName: '烈娜塔', championTitle: '炼金男爵', locked: true, active: false, spells: ['SummonerFlash', 'SummonerDot'] }
      ]
    },
    ingame: {
      gameMode: 'CLASSIC', // 'CLASSIC' (召唤师峡谷) | 'ARAM' / 'KIWI' (大乱斗/海克斯大乱斗，自动精简野区和视野列)
      gameTime: 881, // 14:41 (对应参考图三节点，15:00刷新峡谷先锋)
      riftElement: 'ocean',
      nextDragonType: 'infernal',
      dragonTimer: '2:19',
      baronTimer: '0:19',
      powerPlay: null,
      firstBloodHappened: false,
      liveFeed: [],
      itemAlerts: [],
      objectiveBanner: null,
      recentItemFlash: {},
      goldHistory: [-200, 120, 340, 180, 520, 740, 890, 1180],
      blueStats: {
        kills: 8,
        gold: 27020,
        towers: 1,
        grubs: 2,
        heralds: 0,
        barons: 0,
        dragons: ['ocean', 'cloud']
      },
      redStats: {
        kills: 4,
        gold: 25810,
        towers: 1,
        grubs: 1,
        heralds: 0,
        barons: 0,
        dragons: []
      },
      bluePlayers: [
        { role: 'TOP', summonerName: 'TheShy', championId: 'Kled', championName: '克烈', level: 9, kills: 0, deaths: 3, assists: 3, cs: 73, wardScore: 15, gold: 4320, damageToChamps: 8420, questDone: false, questProgress: 64, roleQuest: { kind: 'top', done: false, progress: 64, rewardType: 'spell', rewardId: 'SummonerTeleport', rewardCount: 0, label: '上单任务' }, items: [3047, 3071, 1028, 1036, 0, 0], itemCounts: [1, 1, 1, 1, 0, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerTeleport'], runes: { keystone: { id: 8010, name: '征服者', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' }, primaryTree: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, secondaryTree: { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, allSix: ddragon.buildSixRunes({ id: 8010, name: '征服者', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' }, { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 82, mpPercent: 100, ultReady: false },
        { role: 'JGL', summonerName: 'Wei', championId: 'Nocturne', championName: '魔腾', level: 9, kills: 1, deaths: 0, assists: 3, cs: 100, wardScore: 27, gold: 5180, damageToChamps: 6910, questDone: true, questProgress: 100, roleQuest: { kind: 'jgl', done: true, progress: 100, rewardType: 'spell', rewardId: 'SummonerSmite', rewardCount: 0, label: '1200' }, items: [6631, 3111, 3133, 2055, 0, 0], itemCounts: [1, 1, 1, 1, 0, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerSmite'], runes: { keystone: { id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, primaryTree: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, secondaryTree: { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }, allSix: ddragon.buildSixRunes({ id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 91, mpPercent: 68, ultReady: true },
        { role: 'MID', summonerName: 'Rookie', championId: 'Annie', championName: '安妮', level: 10, kills: 1, deaths: 1, assists: 1, cs: 133, wardScore: 15, gold: 5648, damageToChamps: 11250, questDone: true, questProgress: 100, roleQuest: { kind: 'mid', done: true, progress: 100, rewardType: 'item', rewardId: 3175, rewardCount: 0, label: '三级鞋' }, items: [6655, 3175, 1056, 1052, 2055, 0], itemCounts: [1, 1, 1, 1, 1, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerTeleport'], runes: { keystone: { id: 8112, name: '电刑', icon: 'perk-images/Styles/Domination/Electrocute/Electrocute.png' }, primaryTree: { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }, secondaryTree: { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }, allSix: ddragon.buildSixRunes({ id: 8112, name: '电刑', icon: 'perk-images/Styles/Domination/Electrocute/Electrocute.png' }, { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }, { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 95, mpPercent: 88, ultReady: true },
        { role: 'BOT', summonerName: 'JiaQi', championId: 'Kaisa', championName: '卡莎', level: 10, kills: 4, deaths: 0, assists: 3, cs: 149, wardScore: 16, gold: 7150, damageToChamps: 13480, questDone: true, questProgress: 100, roleQuest: { kind: 'bot', done: true, progress: 100, rewardType: 'item', rewardId: 3006, rewardCount: 0, label: '专属鞋槽' }, items: [3124, 3133, 1037, 1055, 0, 0], itemCounts: [1, 1, 1, 1, 0, 0], trinket: 3363, spells: ['SummonerFlash', 'SummonerBarrier'], runes: { keystone: { id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, primaryTree: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, secondaryTree: { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }, allSix: ddragon.buildSixRunes({ id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 94, mpPercent: 76, ultReady: true },
        { role: 'SUP', summonerName: 'Meiko', championId: 'Lulu', championName: '璐璐', level: 8, kills: 2, deaths: 0, assists: 5, cs: 18, wardScore: 39, gold: 4722, damageToChamps: 4860, questDone: true, questProgress: 100, roleQuest: { kind: 'sup', done: true, progress: 100, rewardType: 'item', rewardId: 2055, rewardCount: 2, label: '真眼槽' }, items: [3869, 6617, 3158, 0, 0, 0], itemCounts: [1, 1, 1, 0, 0, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerHeal'], runes: { keystone: { id: 8214, name: '召唤：艾黎', icon: 'perk-images/Styles/Sorcery/SummonAery/SummonAery.png' }, primaryTree: { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }, secondaryTree: { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, allSix: ddragon.buildSixRunes({ id: 8214, name: '召唤：艾黎', icon: 'perk-images/Styles/Sorcery/SummonAery/SummonAery.png' }, { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }, { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 89, mpPercent: 72, ultReady: true }
      ],
      redPlayers: [
        { role: 'TOP', summonerName: 'Zeus', championId: 'Olaf', championName: '奥拉夫', level: 11, kills: 1, deaths: 2, assists: 1, cs: 116, wardScore: 13, gold: 5520, damageToChamps: 10840, questDone: true, questProgress: 100, roleQuest: { kind: 'top', done: true, progress: 100, rewardType: 'spell', rewardId: 'SummonerTeleport', rewardCount: 0, label: '强化TP' }, items: [6631, 3047, 1028, 1055, 0, 0], itemCounts: [1, 1, 1, 1, 0, 0], trinket: 3363, spells: ['SummonerFlash', 'SummonerTeleport'], runes: { keystone: { id: 8010, name: '征服者', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' }, primaryTree: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, secondaryTree: { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }, allSix: ddragon.buildSixRunes({ id: 8010, name: '征服者', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' }, { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 86, mpPercent: 64, ultReady: true },
        { role: 'JGL', summonerName: 'Kanavi', championId: 'Qiyana', championName: '奇亚娜', level: 9, kills: 0, deaths: 1, assists: 3, cs: 112, wardScore: 15, gold: 4858, damageToChamps: 6420, questDone: true, questProgress: 100, roleQuest: { kind: 'jgl', done: true, progress: 100, rewardType: 'spell', rewardId: 'SummonerSmite', rewardCount: 0, label: '1200' }, items: [6692, 3158, 1036, 0, 0, 0], itemCounts: [1, 1, 1, 0, 0, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerSmite'], runes: { keystone: { id: 8369, name: '先攻', icon: 'perk-images/Styles/Inspiration/FirstStrike/FirstStrike.png' }, primaryTree: { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }, secondaryTree: { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }, allSix: ddragon.buildSixRunes({ id: 8369, name: '先攻', icon: 'perk-images/Styles/Inspiration/FirstStrike/FirstStrike.png' }, { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }, { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 78, mpPercent: 55, ultReady: true },
        { role: 'MID', summonerName: 'Zeka', championId: 'Lissandra', championName: '丽桑卓', level: 10, kills: 3, deaths: 1, assists: 1, cs: 134, wardScore: 19, gold: 5100, damageToChamps: 9930, questDone: true, questProgress: 100, roleQuest: { kind: 'mid', done: true, progress: 100, rewardType: 'item', rewardId: 3173, rewardCount: 0, label: '三级鞋' }, items: [3152, 3173, 1082, 1056, 2055, 0], itemCounts: [1, 1, 1, 1, 2, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerTeleport'], runes: { keystone: { id: 8439, name: '余震', icon: 'perk-images/Styles/Resolve/VeteranAftershock/VeteranAftershock.png' }, primaryTree: { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, secondaryTree: { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }, allSix: ddragon.buildSixRunes({ id: 8439, name: '余震', icon: 'perk-images/Styles/Resolve/VeteranAftershock/VeteranAftershock.png' }, { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 88, mpPercent: 74, ultReady: true },
        { role: 'BOT', summonerName: 'Gumayusi', championId: 'Kalista', championName: '卡莉丝塔', level: 9, kills: 0, deaths: 2, assists: 0, cs: 147, wardScore: 14, gold: 5050, damageToChamps: 8760, questDone: false, questProgress: 82, roleQuest: { kind: 'bot', done: false, progress: 82, rewardType: 'item', rewardId: 3006, rewardCount: 0, label: '下路任务' }, items: [3153, 3006, 1055, 1042, 0, 0], itemCounts: [1, 1, 1, 1, 0, 0], trinket: 3363, spells: ['SummonerFlash', 'SummonerBarrier'], runes: { keystone: { id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, primaryTree: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, secondaryTree: { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }, allSix: ddragon.buildSixRunes({ id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' }, { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' }, { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 90, mpPercent: 81, ultReady: true },
        { role: 'SUP', summonerName: 'Delight', championId: 'Renata', championName: '烈娜塔', level: 7, kills: 0, deaths: 2, assists: 1, cs: 25, wardScore: 36, gold: 3522, damageToChamps: 3910, questDone: true, questProgress: 100, roleQuest: { kind: 'sup', done: true, progress: 100, rewardType: 'item', rewardId: 2055, rewardCount: 2, label: '真眼槽' }, items: [3869, 3158, 1028, 0, 0, 0], itemCounts: [1, 1, 1, 0, 0, 0], trinket: 3364, spells: ['SummonerFlash', 'SummonerDot'], runes: { keystone: { id: 8465, name: '守护者', icon: 'perk-images/Styles/Resolve/Guardian/Guardian.png' }, primaryTree: { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, secondaryTree: { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }, allSix: ddragon.buildSixRunes({ id: 8465, name: '守护者', icon: 'perk-images/Styles/Resolve/Guardian/Guardian.png' }, { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' }, { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' }) }, isDead: false, respawnTimer: 0, hpPercent: 76, mpPercent: 62, ultReady: true }
      ]
    },
    simulator: {
      running: false,
      mode: 'idle'
    },
    connector: {
      enabled: true,
      lcuConnected: false,
      inGameConnected: false,
      needAdminHint: false,
      lcuPort: null,
      lastMessage: '正在初始化国服客户端探测器...'
    }
  };
}

let state = createInitialState();

function loadUserSettings() {
  try {
    if (fs.existsSync(USER_SETTINGS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(USER_SETTINGS_FILE, 'utf8'));
      state = deepMerge(state, saved);
      // 局内 OB 始终保持清爽无中屏遮挡
      if (state.obOptions) {
        state.obOptions.showDamagePanel = false;
        state.obOptions.showGoldGraph = false;
      }
    }
  } catch (e) {
    console.warn('[Config] 读取本地个性化配置失败:', e.message);
  }
}

function saveUserSettings() {
  try {
    if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const persistPayload = {
      theme: state.theme,
      obOptions: {
        ...state.obOptions,
        showDamagePanel: false,
        showGoldGraph: false
      },
      tournament: state.tournament,
      teams: state.teams
    };
    fs.writeFileSync(USER_SETTINGS_FILE, JSON.stringify(persistPayload, null, 2), 'utf8');
  } catch (_) {}
}

loadUserSettings();
const sseClients = new Set();

function deepMerge(target, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return source;
  }
  const out = { ...target };
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = out[key];
    if (
      sv &&
      typeof sv === 'object' &&
      !Array.isArray(sv) &&
      tv &&
      typeof tv === 'object' &&
      !Array.isArray(tv)
    ) {
      out[key] = deepMerge(tv, sv);
    } else {
      out[key] = sv;
    }
  }
  return out;
}

function broadcastState() {
  state.ddragonVersion = ddragon.version;
  const payload = `data: ${JSON.stringify(state)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

function patchState(patch) {
  state = deepMerge(state, patch);
  // 同步更新选手 ID 到当前 BP 槽位 (当导播修改阵容名单时)
  if (patch.teams) {
    if (patch.teams.blue?.players && Array.isArray(state.draft.bluePicks)) {
      state.draft.bluePicks.forEach((slot, i) => {
        if (state.teams.blue.players[i]) slot.summonerName = state.teams.blue.players[i];
      });
    }
    if (patch.teams.red?.players && Array.isArray(state.draft.redPicks)) {
      state.draft.redPicks.forEach((slot, i) => {
        if (state.teams.red.players[i]) slot.summonerName = state.teams.red.players[i];
      });
    }
  }
  if (patch.theme || patch.obOptions || patch.tournament || patch.teams) {
    saveUserSettings();
  }
  broadcastState();
}

// 手动网页 BP 倒计时驱动器
setInterval(() => {
  if (state.draft.manualCountdownActive && !state.simulator.running) {
    if (state.draft.timer > 0) {
      state.draft.timer -= 1;
      broadcastState();
    }
  }
}, 1000);

const simulator = new BroadcastSimulator(() => state, patchState);
const connector = new CnLeagueConnector(ddragon, (patch) => {
  // 当正在运行演示模拟器时，不让后台探测覆盖演示画面
  if (state.simulator.running && (patch.draft || patch.ingame)) {
    if (patch.connector) patchState({ connector: patch.connector });
    return;
  }
  patchState(patch);
});

function handleManualDraftAction(body) {
  simulator.stop();
  const draft = JSON.parse(JSON.stringify(state.draft));
  const action = body.action;

  const applyStepFocus = (idx) => {
    draft.blueBans.forEach((b) => { b.active = false; });
    draft.redBans.forEach((b) => { b.active = false; });
    draft.bluePicks.forEach((p) => { p.active = false; });
    draft.redPicks.forEach((p) => { p.active = false; });

    if (idx < 0 || idx >= PRO_20_STEPS.length) {
      draft.stepIndex = PRO_20_STEPS.length;
      draft.activeSide = 'both';
      draft.phase = 'FINALIZATION // 战术调整与英雄交换';
      draft.timer = 30;
      return;
    }

    const step = PRO_20_STEPS[idx];
    draft.stepIndex = idx;
    draft.activeSide = step.side;
    draft.phase = `${step.side === 'blue' ? state.teams.blue.tag : state.teams.red.tag} // ${step.label}`;
    draft.timer = 30;
    if (step.type === 'ban') {
      (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index].active = true;
    } else {
      (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index].active = true;
    }
  };

  if (action === 'reset') {
    draft.blueBans = Array.from({ length: 5 }, () => ({ championId: null, championName: '', completed: false, active: false }));
    draft.redBans = Array.from({ length: 5 }, () => ({ championId: null, championName: '', completed: false, active: false }));
    const roles = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];
    const defaultSpells = [
      ['SummonerFlash', 'SummonerTeleport'],
      ['SummonerFlash', 'SummonerSmite'],
      ['SummonerFlash', 'SummonerTeleport'],
      ['SummonerFlash', 'SummonerBarrier'],
      ['SummonerFlash', 'SummonerDot']
    ];
    draft.bluePicks = roles.map((role, i) => ({
      role,
      summonerName: state.teams.blue.players[i] || `BLUE ${i + 1}`,
      championId: null,
      championName: '',
      championTitle: '',
      locked: false,
      active: false,
      spells: defaultSpells[i]
    }));
    draft.redPicks = roles.map((role, i) => ({
      role,
      summonerName: state.teams.red.players[i] || `RED ${i + 1}`,
      championId: null,
      championName: '',
      championTitle: '',
      locked: false,
      active: false,
      spells: defaultSpells[i]
    }));
    draft.manualCountdownActive = true;
    applyStepFocus(0);
    patchState({ activeScene: 'bp', draft });
    return;
  }

  if (action === 'toggleTimer') {
    draft.manualCountdownActive = !draft.manualCountdownActive;
    patchState({ draft });
    return;
  }

  if (action === 'hover' && body.championId) {
    const idx = draft.stepIndex;
    if (idx >= 0 && idx < PRO_20_STEPS.length) {
      const step = PRO_20_STEPS[idx];
      const champ = ddragon.resolveChampion(body.championId);
      if (!champ) return;
      warmChampionAssets(champ.id);
      if (step.type === 'ban') {
        const slot = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
        slot.championId = champ.id;
        slot.championName = champ.title;
        slot.completed = false;
        slot.active = true;
      } else {
        const slot = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
        slot.championId = champ.id;
        slot.championName = champ.title;
        slot.championTitle = champ.name;
        slot.locked = false;
        slot.active = true;
      }
      patchState({ activeScene: 'bp', draft });
    }
    return;
  }

  if (action === 'lock') {
    const idx = draft.stepIndex;
    if (idx >= 0 && idx < PRO_20_STEPS.length) {
      const step = PRO_20_STEPS[idx];
      if (step.type === 'ban') {
        const slot = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
        slot.completed = true;
        slot.active = false;
      } else {
        const slot = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
        if (!slot.championId) return; // 选人阶段必须先选定英雄才能锁定
        slot.locked = true;
        slot.active = false;
      }
      applyStepFocus(idx + 1);
      patchState({ activeScene: 'bp', draft });
    }
    return;
  }

  if (action === 'prev') {
    const prevIdx = Math.max(0, (draft.stepIndex || 0) - 1);
    const step = PRO_20_STEPS[prevIdx];
    if (step.type === 'ban') {
      const slot = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
      slot.completed = false;
    } else {
      const slot = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
      slot.locked = false;
    }
    applyStepFocus(prevIdx);
    patchState({ activeScene: 'bp', draft });
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(payload);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf'
};

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsed.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  if (req.method === 'GET' && pathname === '/cdn-proxy') {
    return handleCdnProxy(req, res, parsed);
  }

  if (req.method === 'GET' && pathname === '/api/warm-champ') {
    const cid = parsed.searchParams.get('id') || '';
    if (cid) warmChampionAssets(cid);
    res.writeHead(204);
    return res.end();
  }

  // SSE 实时推送通道
  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, { ...state, serverBootId: SERVER_BOOT_ID });
  }

  if (req.method === 'GET' && pathname === '/api/champions') {
    return sendJson(res, 200, {
      version: ddragon.version,
      champions: ddragon.championList
    });
  }

  if (req.method === 'POST') {
    try {
      const body = await readJsonBody(req);

      if (pathname === '/api/patch') {
        if (body?.ingame && typeof body.ingame.nextDragonType === 'string') {
          connector.setManualDragonOverride(body.ingame.nextDragonType);
        }
        if (body?.manualDragonKillSide) {
          connector.recordManualDragonKill(body.manualDragonKillSide, body.manualDragonType || '');
        }
        patchState(body);
        return sendJson(res, 200, { ok: true, state });
      }

      if (pathname === '/api/swap-sides') {
        const oldBlue = JSON.parse(JSON.stringify(state.teams.blue));
        const oldRed = JSON.parse(JSON.stringify(state.teams.red));
        patchState({
          teams: {
            blue: oldRed,
            red: oldBlue
          }
        });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/fearless/record-current') {
        const bluePicked = state.draft.bluePicks.map((p) => p.championId).filter(Boolean);
        const redPicked = state.draft.redPicks.map((p) => p.championId).filter(Boolean);
        const nextGames = [...state.fearlessGames];
        const gNum = state.tournament.gameNumber;
        const existIdx = nextGames.findIndex((g) => g.game === gNum);
        const entry = { game: gNum, blue: bluePicked, red: redPicked };
        if (existIdx >= 0) nextGames[existIdx] = entry;
        else nextGames.push(entry);

        patchState({
          fearlessGames: nextGames,
          tournament: {
            ...state.tournament,
            gameNumber: Math.min(5, gNum + 1)
          }
        });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/fearless/clear') {
        patchState({
          fearlessGames: [],
          tournament: { ...state.tournament, gameNumber: 1 }
        });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/draft/manual-action') {
        handleManualDraftAction(body);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/simulator') {
        if (body.action === 'bp') simulator.startBpDemo();
        else if (body.action === 'ob') simulator.startObDemo();
        else simulator.stop();
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/connector') {
        if (typeof body.enabled === 'boolean') connector.setEnabled(body.enabled);
        if (typeof body.customClientDir === 'string') connector.setCustomClientDir(body.customClientDir);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/rofl/load') {
        const filePath = String(body.filePath || '').trim();
        if (!filePath) return sendJson(res, 400, { ok: false, error: '请填写 .rofl 文件路径' });
        simulator.stop();
        const parsed = parseRoflFile(filePath, ddragon);
        patchState({
          activeScene: 'ob',
          ingame: {
            gameMode: parsed.gameMode,
            gameTime: parsed.gameTime,
            powerPlay: null,
            blueStats: parsed.blueStats,
            redStats: parsed.redStats,
            bluePlayers: parsed.bluePlayers,
            redPlayers: parsed.redPlayers
          },
          obOptions: {
            showDamagePanel: false
          }
        });
        return sendJson(res, 200, { ok: true, gameMode: parsed.gameMode, gameTime: parsed.gameTime });
      }
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 静态页面路由映射
  let relFile = pathname;
  if (pathname === '/' || pathname === '/admin') relFile = '/index.html';
  else if (pathname === '/bp') relFile = '/bp.html';
  else if (pathname === '/ob') relFile = '/ob.html';
  else if (pathname === '/stage') relFile = '/stage.html';

  const safePath = path.normalize(path.join(PUBLIC_DIR, relFile));
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(safePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store, no-cache, must-revalidate'
    });
    res.end(content);
  });
});

(async () => {
  await ddragon.init();
  state.ddragonVersion = ddragon.version;
  connector.start();
  // 启动后后台静默预热重做英雄最新版原画与竖卡，选人时 0ms 秒出
  for (const cid of ['Fiddlesticks', 'Jax', 'Shyvana', 'XinZhao', 'Syndra', 'Viktor', 'Leblanc']) {
    warmChampionAssets(cid);
  }

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log('============================================================');
      console.log(`  [提示] 端口 ${PORT} 已在运行中，无需重复启动！`);
      console.log(`  请直接打开浏览器访问: http://localhost:${PORT}/`);
      console.log('  如需重启，请先双击运行「停止导播系统.bat」。');
      console.log('============================================================');
      process.exit(0);
    }
    console.error('[Server Error]', err);
    process.exit(1);
  });

  server.listen(PORT, () => {
    console.log('============================================================');
    console.log('  英雄联盟国服 专属 BP & 局内 OB 美化导播系统 (独立本地运行)');
    console.log('============================================================');
    console.log(`  [导播中控台]      http://localhost:${PORT}/`);
    console.log(`  [OBS BP 浏览器源] http://localhost:${PORT}/bp?obs=1`);
    console.log(`  [OBS OB 浏览器源] http://localhost:${PORT}/ob?obs=1`);
    console.log('  [关闭方法]        直接关闭本窗口，或双击「停止导播系统.bat」');
    console.log('============================================================');
  });
})();
