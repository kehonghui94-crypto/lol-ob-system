const https = require('https');
const fs = require('fs');
const path = require('path');

const CACHE_DIR = path.join(__dirname, '.cache');

// 内置热门英雄离线兜底字典 (确保断网或 Data Dragon 抖动时依然能正常演示和解析)
const FALLBACK_CHAMPIONS = [
  { key: 266, id: 'Aatrox', name: '暗裔剑魔', title: '亚托克斯', roles: ['TOP'] },
  { key: 103, id: 'Ahri', name: '九尾妖狐', title: '阿狸', roles: ['MID'] },
  { key: 84, id: 'Akali', name: '离群之刺', title: '阿卡丽', roles: ['MID', 'TOP'] },
  { key: 12, id: 'Alistar', name: '牛头酋长', title: '阿利斯塔', roles: ['SUP'] },
  { key: 799, id: 'Ambessa', name: '铁血狼母', title: '安蓓萨', roles: ['TOP', 'JGL'] },
  { key: 523, id: 'Aphelios', name: '残月之肃', title: '厄斐琉斯', roles: ['BOT'] },
  { key: 22, id: 'Ashe', name: '寒冰射手', title: '艾希', roles: ['BOT', 'SUP'] },
  { key: 893, id: 'Aurora', name: '双界灵兔', title: '阿萝拉', roles: ['MID', 'TOP'] },
  { key: 268, id: 'Azir', name: '沙漠皇帝', title: '阿兹尔', roles: ['MID'] },
  { key: 201, id: 'Braum', name: '弗雷尔卓德之心', title: '布隆', roles: ['SUP'] },
  { key: 51, id: 'Caitlyn', name: '皮城女警', title: '凯特琳', roles: ['BOT'] },
  { key: 164, id: 'Camille', name: '青钢影', title: '卡蜜尔', roles: ['TOP'] },
  { key: 42, id: 'Corki', name: '英勇投弹手', title: '库奇', roles: ['MID', 'BOT'] },
  { key: 81, id: 'Ezreal', name: '探险家', title: '伊泽瑞尔', roles: ['BOT'] },
  { key: 3, id: 'Galio', name: '正义巨像', title: '加里奥', roles: ['MID', 'SUP'] },
  { key: 150, id: 'Gnar', name: '迷失之牙', title: '纳尔', roles: ['TOP'] },
  { key: 79, id: 'Gragas', name: '酒桶', title: '古拉加斯', roles: ['TOP', 'JGL'] },
  { key: 887, id: 'Gwen', name: '灵罗娃娃', title: '格温', roles: ['TOP'] },
  { key: 910, id: 'Hwei', name: '异画师', title: '彗', roles: ['MID'] },
  { key: 59, id: 'JarvanIV', name: '德玛西亚皇子', title: '嘉文四世', roles: ['JGL'] },
  { key: 24, id: 'Jax', name: '武器大师', title: '贾克斯', roles: ['TOP'] },
  { key: 126, id: 'Jayce', name: '未来守护者', title: '杰斯', roles: ['TOP', 'MID'] },
  { key: 202, id: 'Jhin', name: '戏命师', title: '烬', roles: ['BOT'] },
  { key: 222, id: 'Jinx', name: '暴走萝莉', title: '金克丝', roles: ['BOT'] },
  { key: 145, id: 'Kaisa', name: '虚空之女', title: '卡莎', roles: ['BOT'] },
  { key: 429, id: 'Kalista', name: '复仇之矛', title: '卡莉丝塔', roles: ['BOT'] },
  { key: 897, id: 'KSante', name: '纳祖芒荣耀', title: '奎桑提', roles: ['TOP'] },
  { key: 7, id: 'Leblanc', name: '诡术妖姬', title: '乐芙兰', roles: ['MID'] },
  { key: 64, id: 'LeeSin', name: '盲僧', title: '李青', roles: ['JGL'] },
  { key: 89, id: 'Leona', name: '曙光女神', title: '蕾欧娜', roles: ['SUP'] },
  { key: 876, id: 'Lillia', name: '含羞蓓蕾', title: '莉莉娅', roles: ['JGL'] },
  { key: 236, id: 'Lucian', name: '圣枪游侠', title: '卢锡安', roles: ['BOT', 'MID'] },
  { key: 57, id: 'Maokai', name: '扭曲树精', title: '茂凯', roles: ['JGL', 'SUP'] },
  { key: 21, id: 'MissFortune', name: '赏金猎人', title: '厄运小姐', roles: ['BOT'] },
  { key: 111, id: 'Nautilus', name: '深海泰坦', title: '诺提勒斯', roles: ['SUP'] },
  { key: 518, id: 'Neeko', name: '万花通灵', title: '妮蔻', roles: ['MID', 'SUP'] },
  { key: 56, id: 'Nocturne', name: '永恒梦魇', title: '魔腾', roles: ['JGL'] },
  { key: 61, id: 'Orianna', name: '发条魔灵', title: '奥莉安娜', roles: ['MID'] },
  { key: 516, id: 'Ornn', name: '山隐之焰', title: '奥恩', roles: ['TOP'] },
  { key: 78, id: 'Poppy', name: '圣锤之毅', title: '波比', roles: ['SUP', 'JGL', 'TOP'] },
  { key: 555, id: 'Pyke', name: '血港鬼影', title: '派克', roles: ['SUP'] },
  { key: 497, id: 'Rakan', name: '幻翎', title: '洛', roles: ['SUP'] },
  { key: 526, id: 'Rell', name: '镕铁少女', title: '芮尔', roles: ['SUP'] },
  { key: 888, id: 'Renata', name: '炼金男爵', title: '烈娜塔', roles: ['SUP'] },
  { key: 58, id: 'Renekton', name: '荒漠屠夫', title: '雷克顿', roles: ['TOP'] },
  { key: 68, id: 'Rumble', name: '机械公敌', title: '兰博', roles: ['TOP'] },
  { key: 13, id: 'Ryze', name: '符文法师', title: '瑞兹', roles: ['MID'] },
  { key: 113, id: 'Sejuani', name: '北地之怒', title: '瑟庄妮', roles: ['JGL'] },
  { key: 72, id: 'Skarner', name: '上古领主', title: '斯卡纳', roles: ['JGL', 'TOP'] },
  { key: 901, id: 'Smolder', name: '炽炎雏龙', title: '斯莫德', roles: ['MID', 'BOT'] },
  { key: 517, id: 'Sylas', name: '解脱者', title: '塞拉斯', roles: ['MID'] },
  { key: 134, id: 'Syndra', name: '暗黑元首', title: '辛德拉', roles: ['MID'] },
  { key: 163, id: 'Taliyah', name: '岩雀', title: '塔莉垭', roles: ['MID', 'JGL'] },
  { key: 412, id: 'Thresh', name: '魂锁典狱长', title: '锤石', roles: ['SUP'] },
  { key: 18, id: 'Tristana', name: '麦林炮手', title: '崔丝塔娜', roles: ['MID', 'BOT'] },
  { key: 110, id: 'Varus', name: '惩戒之箭', title: '韦鲁斯', roles: ['BOT'] },
  { key: 254, id: 'Vi', name: '皮城执法官', title: '蔚', roles: ['JGL'] },
  { key: 234, id: 'Viego', name: '破败之王', title: '佛耶戈', roles: ['JGL'] },
  { key: 62, id: 'MonkeyKing', name: '齐天大圣', title: '孙悟空', roles: ['JGL', 'TOP'] },
  { key: 498, id: 'Xayah', name: '逆羽', title: '霞', roles: ['BOT'] },
  { key: 5, id: 'XinZhao', name: '德邦总管', title: '赵信', roles: ['JGL'] },
  { key: 777, id: 'Yone', name: '封魔剑魂', title: '永恩', roles: ['MID', 'TOP'] },
  { key: 115, id: 'Ziggs', name: '爆破鬼才', title: '吉格斯', roles: ['BOT', 'MID'] }
];

// 召唤师技能标准映射 (支持 LCU 数字 spellId 与 2999 中文显示名)
const SUMMONER_SPELLS = {
  1: { id: 'SummonerBoost', name: '净化' },
  3: { id: 'SummonerExhaust', name: '虚弱' },
  4: { id: 'SummonerFlash', name: '闪现' },
  6: { id: 'SummonerHaste', name: '幽灵疾步' },
  7: { id: 'SummonerHeal', name: '治疗术' },
  11: { id: 'SummonerSmite', name: '惩戒' },
  12: { id: 'SummonerTeleport', name: '传送' },
  14: { id: 'SummonerDot', name: '引燃' },
  21: { id: 'SummonerBarrier', name: '屏障' },
  32: { id: 'SummonerSnowball', name: '标记' }
};

// 全量基石符文与五大符文系离线兜底字典 (Data Dragon 官图路径，零延迟兜底)
const FALLBACK_RUNES = {
  8000: { id: 8000, name: '精密', icon: 'perk-images/Styles/7201_Precision.png' },
  8100: { id: 8100, name: '主宰', icon: 'perk-images/Styles/7200_Domination.png' },
  8200: { id: 8200, name: '巫术', icon: 'perk-images/Styles/7202_Sorcery.png' },
  8300: { id: 8300, name: '启迪', icon: 'perk-images/Styles/7203_Whimsy.png' },
  8400: { id: 8400, name: '坚决', icon: 'perk-images/Styles/7204_Resolve.png' },
  8005: { id: 8005, name: '强攻', icon: 'perk-images/Styles/Precision/PressTheAttack/PressTheAttack.png' },
  8008: { id: 8008, name: '致命节奏', icon: 'perk-images/Styles/Precision/LethalTempo/LethalTempoTemp.png' },
  8021: { id: 8021, name: '迅捷步法', icon: 'perk-images/Styles/Precision/FleetFootwork/FleetFootwork.png' },
  8010: { id: 8010, name: '征服者', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' },
  8112: { id: 8112, name: '电刑', icon: 'perk-images/Styles/Domination/Electrocute/Electrocute.png' },
  8128: { id: 8128, name: '黑暗收割', icon: 'perk-images/Styles/Domination/DarkHarvest/DarkHarvest.png' },
  9923: { id: 9923, name: '丛刃', icon: 'perk-images/Styles/Domination/HailOfBlades/HailOfBlades.png' },
  8214: { id: 8214, name: '召唤：艾黎', icon: 'perk-images/Styles/Sorcery/SummonAery/SummonAery.png' },
  8229: { id: 8229, name: '奥术彗星', icon: 'perk-images/Styles/Sorcery/ArcaneComet/ArcaneComet.png' },
  8230: { id: 8230, name: '相位猛冲', icon: 'perk-images/Styles/Sorcery/PhaseRush/PhaseRush.png' },
  8437: { id: 8437, name: '不灭之握', icon: 'perk-images/Styles/Resolve/GraspOfTheUndying/GraspOfTheUndying.png' },
  8439: { id: 8439, name: '余震', icon: 'perk-images/Styles/Resolve/VeteranAftershock/VeteranAftershock.png' },
  8465: { id: 8465, name: '守护者', icon: 'perk-images/Styles/Resolve/Guardian/Guardian.png' },
  8351: { id: 8351, name: '冰川增幅', icon: 'perk-images/Styles/Inspiration/GlacialAugment/GlacialAugment.png' },
  8360: { id: 8360, name: '启封的秘籍', icon: 'perk-images/Styles/Inspiration/UnsealedSpellbook/UnsealedSpellbook.png' },
  8369: { id: 8369, name: '先攻', icon: 'perk-images/Styles/Inspiration/FirstStrike/FirstStrike.png' }
};

// 五大符文系默认小符文兜底 (当实况 2999 仅返回基石+主副系或人机对战时，补齐完整 6 格统一视觉)
const DEFAULT_TREE_MINORS = {
  8000: [
    { id: 9111, name: '凯旋', icon: 'perk-images/Styles/Precision/Triumph.png' },
    { id: 9104, name: '传说：欢欣', icon: 'perk-images/Styles/Precision/LegendAlacrity/LegendAlacrity.png' },
    { id: 8014, name: '致命一击', icon: 'perk-images/Styles/Precision/CoupDeGrace/CoupDeGrace.png' }
  ],
  8100: [
    { id: 8143, name: '猛然冲击', icon: 'perk-images/Styles/Domination/SuddenImpact/SuddenImpact.png' },
    { id: 8137, name: '第六感', icon: 'perk-images/Styles/Domination/SixthSense/SixthSense.png' },
    { id: 8135, name: '寻宝猎人', icon: 'perk-images/Styles/Domination/TreasureHunter/TreasureHunter.png' }
  ],
  8200: [
    { id: 8226, name: '法力流系带', icon: 'perk-images/Styles/Sorcery/ManaflowBand/ManaflowBand.png' },
    { id: 8210, name: '超然', icon: 'perk-images/Styles/Sorcery/Transcendence/Transcendence.png' },
    { id: 8237, name: '焦灼', icon: 'perk-images/Styles/Sorcery/Scorch/Scorch.png' }
  ],
  8300: [
    { id: 8304, name: '神奇之鞋', icon: 'perk-images/Styles/Inspiration/MagicalFootwear/MagicalFootwear.png' },
    { id: 8345, name: '饼干配送', icon: 'perk-images/Styles/Inspiration/BiscuitDelivery/BiscuitDelivery.png' },
    { id: 8347, name: '星界洞悉', icon: 'perk-images/Styles/Inspiration/CosmicInsight/CosmicInsight.png' }
  ],
  8400: [
    { id: 8446, name: '爆破', icon: 'perk-images/Styles/Resolve/Demolish/Demolish.png' },
    { id: 8473, name: '骸骨镀层', icon: 'perk-images/Styles/Resolve/BonePlating/BonePlating.png' },
    { id: 8451, name: '过度生长', icon: 'perk-images/Styles/Resolve/Overgrowth/Overgrowth.png' }
  ]
};

// 2026 S16 装备分类集合 (三级鞋、全靴子、打野蛋、辅助任务装)
const TIER3_BOOTS_IDS = new Set([3168, 3170, 3171, 3173, 3174, 3175, 3176]);
const ALL_BOOTS_IDS = new Set([
  1001, 2422, 3005, 3006, 3008, 3009, 3010, 3013, 3020, 3047, 3111, 3117, 3158,
  3168, 3170, 3171, 3173, 3174, 3175, 3176,
  773006, 773009, 773020, 773047, 773111, 773117, 773158
]);
const JUNGLE_EGG_IDS = new Set([1101, 1102, 1103, 1105, 1106, 1107]);
const SUPPORT_FINAL_IDS = new Set([3869, 3870, 3871, 3876, 3877]);
const SUPPORT_ALL_IDS = new Set([3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877]);

function fetchJson(url, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout fetching ${url}`));
    });
  });
}

class DataDragonService {
  constructor() {
    this.version = '15.5.1';
    this.championsByKey = new Map();
    this.championsById = new Map();
    this.championsByCnName = new Map();
    this.itemGoldById = new Map();
    this.itemMetaById = new Map();
    this.runesById = new Map();
    this.runesByName = new Map();
    this.runeTreesById = new Map();
    this.championList = [];
    this._seedFallback();
  }

  _seedFallback() {
    this.championsByKey.clear();
    this.championsById.clear();
    this.championsByCnName.clear();
    for (const c of FALLBACK_CHAMPIONS) {
      this._registerChampion(c);
    }
    for (const r of Object.values(FALLBACK_RUNES)) {
      this._registerRune(r);
    }
    this.championList = Array.from(this.championsById.values()).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
  }

  _registerRune(rune) {
    if (!rune || !rune.id) return;
    const rec = {
      id: Number(rune.id),
      name: rune.name || String(rune.id),
      icon: rune.icon || ''
    };
    this.runesById.set(rec.id, rec);
    if (rec.name) this.runesByName.set(rec.name, rec);
  }

  _registerChampion(champ) {
    const record = {
      key: Number(champ.key),
      id: champ.id,
      name: champ.name,
      title: champ.title || champ.name,
      roles: champ.roles || []
    };
    this.championsByKey.set(record.key, record);
    this.championsById.set(record.id.toLowerCase(), record);
    if (record.name) this.championsByCnName.set(record.name, record);
    if (record.title) this.championsByCnName.set(record.title, record);
  }

  async init() {
    try {
      if (!fs.existsSync(CACHE_DIR)) {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
      }
      const cacheFile = path.join(CACHE_DIR, 'ddragon_zh_CN.json');

      // 先尝试读取本地缓存提升启动速度
      if (fs.existsSync(cacheFile)) {
        const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (cached && cached.version && cached.champions && cached.items) {
          this.version = cached.version;
          this._loadFromPayload(cached.champions, cached.items, cached.runes);
        }
      }

      // 异步检查最新 Data Dragon 版本并更新 (含官方符文表 runesReforged.json)
      const versions = await fetchJson('https://ddragon.leagueoflegends.com/api/versions.json');
      if (Array.isArray(versions) && versions.length > 0) {
        const latest = versions[0];
        let cachedHasRunes = false;
        if (fs.existsSync(cacheFile)) {
          try {
            const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
            cachedHasRunes = Array.isArray(c.runes) && c.runes.length > 0;
          } catch (_) {}
        }
        const needRefresh = !fs.existsSync(cacheFile) || latest !== this.version || !cachedHasRunes;
        if (needRefresh) {
          const [champJson, itemJson, runesJson] = await Promise.all([
            fetchJson(`https://ddragon.leagueoflegends.com/cdn/${latest}/data/zh_CN/champion.json`),
            fetchJson(`https://ddragon.leagueoflegends.com/cdn/${latest}/data/zh_CN/item.json`),
            fetchJson(`https://ddragon.leagueoflegends.com/cdn/${latest}/data/zh_CN/runesReforged.json`).catch(() => [])
          ]);
          this.version = latest;
          this._loadFromPayload(champJson.data, itemJson.data, runesJson);
          fs.writeFileSync(
            cacheFile,
            JSON.stringify({
              version: latest,
              champions: champJson.data,
              items: itemJson.data,
              runes: runesJson
            }),
            'utf8'
          );
        }
      }
      console.log(`[DataDragon] 已就绪 (版本: ${this.version}, 英雄数: ${this.championList.length}, 装备数: ${this.itemGoldById.size}, 符文数: ${this.runesById.size})`);
    } catch (err) {
      console.warn(`[DataDragon] 在线同步超时或离线，已启用内置国服英雄字典 (${err.message})`);
    }
  }

  _loadFromPayload(championsObj, itemsObj, runesArr) {
    if (championsObj) {
      for (const id of Object.keys(championsObj)) {
        const raw = championsObj[id];
        const existing = this.championsById.get(id.toLowerCase());
        this._registerChampion({
          key: Number(raw.key),
          id: raw.id,
          name: raw.name, // 国服如 "暗裔剑魔"
          title: raw.title, // 国服如 "亚托克斯"
          roles: existing ? existing.roles : (raw.tags || [])
        });
      }
      this.championList = Array.from(this.championsById.values()).sort((a, b) =>
        a.id.localeCompare(b.id)
      );
    }
    if (itemsObj) {
      for (const itemId of Object.keys(itemsObj)) {
        const item = itemsObj[itemId];
        const totalGold = item && item.gold ? Number(item.gold.total || 0) : 0;
        const hasInto = Array.isArray(item?.into) && item.into.length > 0;
        const tags = Array.isArray(item?.tags) ? item.tags : [];
        this.itemGoldById.set(Number(itemId), totalGold);
        this.itemMetaById.set(Number(itemId), {
          id: Number(itemId),
          name: item.name || `装备 #${itemId}`,
          gold: totalGold,
          hasInto,
          tags,
          depth: Number(item?.depth || 1)
        });
      }
    }
    if (Array.isArray(runesArr)) {
      for (const tree of runesArr) {
        this._registerRune({ id: tree.id, name: tree.name, icon: tree.icon });
        const slotDefaults = [];
        if (Array.isArray(tree.slots)) {
          for (const slot of tree.slots) {
            if (Array.isArray(slot.runes) && slot.runes.length > 0) {
              slotDefaults.push({
                id: Number(slot.runes[0].id),
                name: slot.runes[0].name,
                icon: slot.runes[0].icon
              });
              for (const r of slot.runes) {
                this._registerRune({ id: r.id, name: r.name, icon: r.icon });
              }
            }
          }
        }
        if (slotDefaults.length >= 4) {
          this.runeTreesById.set(Number(tree.id), slotDefaults);
        }
      }
    }
  }

  /**
   * 兼容 LCU 数字 championId、英文 ID、国服中文名/称号、以及 2999 接口的 rawChampionName
   */
  resolveChampion(input, rawChampionName = '') {
    if (rawChampionName && typeof rawChampionName === 'string') {
      const match = rawChampionName.match(/game_character_displayname_([A-Za-z0-9_]+)/i);
      if (match && match[1]) {
        const byRaw = this.championsById.get(match[1].toLowerCase());
        if (byRaw) return byRaw;
      }
    }
    if (input === null || input === undefined || input === '' || input === 0 || input === '0') {
      return null;
    }
    if (typeof input === 'number' || /^\d+$/.test(String(input))) {
      return this.championsByKey.get(Number(input)) || null;
    }
    const str = String(input).trim();
    const byId = this.championsById.get(str.toLowerCase());
    if (byId) return byId;
    const byCn = this.championsByCnName.get(str);
    if (byCn) return byCn;
    return {
      key: 0,
      id: str.replace(/[^A-Za-z0-9]/g, '') || 'Aatrox',
      name: str,
      title: str,
      roles: []
    };
  }

  resolveSpell(input, rawDisplayName = '') {
    if (typeof input === 'number' || /^\d+$/.test(String(input))) {
      return SUMMONER_SPELLS[Number(input)] || { id: 'SummonerFlash', name: '闪现' };
    }
    if (rawDisplayName && typeof rawDisplayName === 'string') {
      for (const sp of Object.values(SUMMONER_SPELLS)) {
        if (rawDisplayName.toLowerCase().includes(sp.id.toLowerCase())) {
          return sp;
        }
      }
      if (rawDisplayName.toLowerCase().includes('smite')) {
        return { id: 'SummonerSmite', name: '惩戒' };
      }
      if (rawDisplayName.toLowerCase().includes('teleport')) {
        return { id: 'SummonerTeleport', name: '传送' };
      }
    }
    const str = String(input || '');
    for (const sp of Object.values(SUMMONER_SPELLS)) {
      if (str.includes(sp.name) || str.toLowerCase() === sp.id.toLowerCase()) {
        return sp;
      }
    }
    if (str.includes('惩戒')) return { id: 'SummonerSmite', name: '惩戒' };
    if (str.includes('传送')) return { id: 'SummonerTeleport', name: '传送' };
    return { id: 'SummonerFlash', name: '闪现' };
  }

  getItemGold(itemId, fallbackPrice = 0) {
    const id = Number(itemId);
    if (!id) return 0;
    if (this.itemGoldById.has(id)) {
      return this.itemGoldById.get(id);
    }
    return Number(fallbackPrice || 0);
  }

  getItemMeta(itemId, fallbackName = '', fallbackPrice = 0) {
    const id = Number(itemId);
    if (!id) return null;
    const meta = this.itemMetaById.get(id);
    if (meta) return meta;
    return {
      id,
      name: fallbackName || `装备 #${id}`,
      gold: Number(fallbackPrice || 0),
      hasInto: false,
      tags: [],
      depth: 1
    };
  }

  /**
   * 判定是否为值得播报的「核心成装 / 辅助终极进化装 / 传说装」
   * 自动过滤血瓶、守卫、眼石、散件与普通一级鞋，杜绝刷屏
   */
  isMajorCompletedItem(itemId, fallbackPrice = 0) {
    const id = Number(itemId);
    if (!id) return false;
    // 排除饰品(3340/3363/3364)、真眼(2055)、药水(2003/2031/2010)、多兰出门装(1054/1055/1056/1082/1083)、打野宠物(1101/1102/1103)
    if (id === 2055 || id === 3340 || id === 3363 || id === 3364) return false;
    if (id === 2003 || id === 2031 || id === 2010 || id === 1054 || id === 1055 || id === 1056 || id === 1082 || id === 1083) return false;
    if (id >= 1101 && id <= 1104) return false;
    // 辅助终极进化装 (3869~3877: 血鸣/天界/梦境/至日/扎兹沙克)
    if (id >= 3869 && id <= 3877) return true;
    const meta = this.itemMetaById.get(id);
    if (meta) {
      if (meta.tags.includes('Consumable') || meta.tags.includes('Trinket')) return false;
      // 成装标准：总价 >= 2200 且不是继续往上合成的小件 (或者 >= 2600 的核心大件如奥恩可升级装)
      if (meta.gold >= 2600) return true;
      if (meta.gold >= 2200 && !meta.hasInto) return true;
      // 梅贾的窃魂卷(3041) / 进化女神泪成装等
      if (id === 3041 || id === 3040 || id === 3042 || id === 3121) return true;
      return false;
    }
    return Number(fallbackPrice || 0) >= 2200;
  }

  resolveRune(idOrName, rawDisplayName = '') {
    if (typeof idOrName === 'number' || /^\d+$/.test(String(idOrName || ''))) {
      const id = Number(idOrName);
      if (this.runesById.has(id)) return this.runesById.get(id);
    }
    if (rawDisplayName && typeof rawDisplayName === 'string') {
      const m = rawDisplayName.match(/(\d{4})/);
      if (m && this.runesById.has(Number(m[1]))) {
        return this.runesById.get(Number(m[1]));
      }
    }
    const str = String(idOrName || '').trim();
    if (str && this.runesByName.has(str)) {
      return this.runesByName.get(str);
    }
    return null;
  }

  /**
   * 为任意选手（包括真人与人机）生成统一完整的 6 枚符文 (1 基石 + 3 主系 + 2 副系)
   * 若已有 exactSix (ROFL / activePlayer.fullRunes)，100% 优先使用真实 6 枚
   */
  buildSixRunes(keystone, primaryTree, secondaryTree, exactSix = []) {
    if (Array.isArray(exactSix) && exactSix.length >= 6) {
      return exactSix.slice(0, 6);
    }
    const ks = keystone && keystone.icon
      ? keystone
      : FALLBACK_RUNES[8010];
    const priId = Number(primaryTree?.id || 8000);
    const subId = Number(secondaryTree?.id || (priId === 8400 ? 8000 : 8400));

    const getMinors = (treeId) => {
      if (DEFAULT_TREE_MINORS[treeId]) return DEFAULT_TREE_MINORS[treeId];
      const loaded = this.runeTreesById.get(treeId);
      if (loaded && loaded.length >= 4) return loaded.slice(1, 4);
      return DEFAULT_TREE_MINORS[8000];
    };

    const priMinors = getMinors(priId);
    const subMinors = getMinors(subId);
    return [
      ks,
      priMinors[0],
      priMinors[1],
      priMinors[2],
      subMinors[0],
      subMinors[2] || subMinors[1]
    ];
  }
}

module.exports = {
  DataDragonService,
  SUMMONER_SPELLS,
  FALLBACK_RUNES,
  TIER3_BOOTS_IDS,
  ALL_BOOTS_IDS,
  JUNGLE_EGG_IDS,
  SUPPORT_FINAL_IDS,
  SUPPORT_ALL_IDS
};
