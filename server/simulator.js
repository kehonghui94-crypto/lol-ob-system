/**
 * S16 全球总决赛 (Worlds 2026) 全流程实时模拟器
 * 支持脱离游戏客户端一键演示：
 * 1. BO5 第五局全局无畏征召 BP 完整 20 步动态博弈 (预选 -> 读秒 -> 扫光锁定 -> 阶段切换 -> 最终调整)
 * 2. S16 局内实时 OB 观战数据流 (经济差变化、装备更新、元素龙魂、纳什男爵 Power Play 推进、全屏高燃横幅播报)
 */

const TOURNAMENT_DRAFT_SEQUENCE = [
  // Phase 1 Bans (6)
  { type: 'ban', side: 'blue', index: 0, hover: 'Rumble', lock: 'Aurora', name: '双界灵兔' },
  { type: 'ban', side: 'red', index: 0, hover: 'Jax', lock: 'Jax', name: '武器大师' },
  { type: 'ban', side: 'blue', index: 1, hover: 'Ashe', lock: 'Kalista', name: '复仇之矛' },
  { type: 'ban', side: 'red', index: 1, hover: 'Yone', lock: 'Yone', name: '封魔剑魂' },
  { type: 'ban', side: 'blue', index: 2, hover: 'Skarner', lock: 'Varus', name: '惩戒之箭' },
  { type: 'ban', side: 'red', index: 2, hover: 'Ziggs', lock: 'Smolder', name: '炽炎雏龙' },
  // Phase 1 Picks (6): B1, R1, R2, B2, B3, R3
  { type: 'pick', side: 'blue', index: 0, hover: 'Gnar', hoverName: '纳尔', champ: 'Ambessa', title: '安蓓萨', cn: '铁血狼母' },
  { type: 'pick', side: 'red', index: 0, hover: 'Ornn', hoverName: '奥恩', champ: 'Gragas', title: '古拉加斯', cn: '酒桶' },
  { type: 'pick', side: 'red', index: 1, hover: 'LeeSin', hoverName: '李青', champ: 'XinZhao', title: '赵信', cn: '德邦总管' },
  { type: 'pick', side: 'blue', index: 1, hover: 'Viego', hoverName: '佛耶戈', champ: 'JarvanIV', title: '嘉文四世', cn: '德玛西亚皇子' },
  { type: 'pick', side: 'blue', index: 2, hover: 'Syndra', hoverName: '辛德拉', champ: 'Ahri', title: '阿狸', cn: '九尾妖狐' },
  { type: 'pick', side: 'red', index: 3, hover: 'Jhin', hoverName: '烬', champ: 'Xayah', title: '霞', cn: '逆羽' },
  // Phase 2 Bans (4): R4, B4, R5, B5
  { type: 'ban', side: 'red', index: 3, hover: 'Rakan', lock: 'Rell', name: '镕铁少女' },
  { type: 'ban', side: 'blue', index: 3, hover: 'Sylas', lock: 'Azir', name: '沙漠皇帝' },
  { type: 'ban', side: 'red', index: 4, hover: 'Kaisa', lock: 'Ezreal', name: '探险家' },
  { type: 'ban', side: 'blue', index: 4, hover: 'Renata', lock: 'Poppy', name: '圣锤之毅' },
  // Phase 2 Picks (4): R4, B4, B5, R5
  { type: 'pick', side: 'red', index: 4, hover: 'Alistar', hoverName: '阿利斯塔', champ: 'Rakan', title: '洛', cn: '幻翎' },
  { type: 'pick', side: 'blue', index: 3, hover: 'Caitlyn', hoverName: '凯特琳', champ: 'Kaisa', title: '卡莎', cn: '虚空之女' },
  { type: 'pick', side: 'blue', index: 4, hover: 'Leona', hoverName: '蕾欧娜', champ: 'Nautilus', title: '诺提勒斯', cn: '深海泰坦' },
  { type: 'pick', side: 'red', index: 2, hover: 'Orianna', hoverName: '奥莉安娜', champ: 'Galio', title: '加里奥', cn: '正义巨像' }
];

class BroadcastSimulator {
  constructor(getState, patchState) {
    this.getState = getState;
    this.patchState = patchState;
    this.mode = 'idle'; // 'idle' | 'bp' | 'ob'
    this._timer = null;
    this._stepIndex = 0;
    this._subTick = 0;
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.mode = 'idle';
    this.patchState({ simulator: { running: false, mode: 'idle' } });
  }

  startBpDemo() {
    this.stop();
    this.mode = 'bp';
    this._stepIndex = 0;
    this._subTick = 0;

    const st = this.getState();
    const emptyBans = () =>
      Array.from({ length: 5 }, () => ({ championId: null, championName: '', completed: false, active: false }));

    const resetPicks = (roster, sidePrefix) => {
      const roles = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];
      const defaultSpells = [
        ['SummonerFlash', 'SummonerTeleport'],
        ['SummonerFlash', 'SummonerSmite'],
        ['SummonerFlash', 'SummonerTeleport'],
        ['SummonerFlash', 'SummonerBarrier'],
        ['SummonerFlash', 'SummonerDot']
      ];
      return roles.map((role, idx) => ({
        role,
        summonerName: roster[idx] || `${sidePrefix} ${idx + 1}`,
        championId: null,
        championName: '',
        championTitle: '',
        locked: false,
        active: false,
        spells: defaultSpells[idx]
      }));
    };

    this.patchState({
      activeScene: 'bp',
      simulator: { running: true, mode: 'bp' },
      draft: {
        phase: 'BAN PHASE 1 // 第一轮禁用',
        activeSide: 'blue',
        stepIndex: 0,
        timer: 28,
        maxTimer: 30,
        bluePicks: resetPicks(st.teams.blue.players, 'BLG'),
        redPicks: resetPicks(st.teams.red.players, 'T1'),
        blueBans: emptyBans(),
        redBans: emptyBans()
      }
    });

    this._timer = setInterval(() => this._tickBp(), 850);
  }

  _tickBp() {
    const st = this.getState();
    const draft = JSON.parse(JSON.stringify(st.draft));

    if (this._stepIndex >= TOURNAMENT_DRAFT_SEQUENCE.length) {
      draft.phase = 'FINALIZATION // 阵容锁定 · 即将进入召唤师峡谷';
      draft.activeSide = 'both';
      draft.timer = Math.max(0, draft.timer - 1);
      for (const p of [...draft.bluePicks, ...draft.redPicks]) p.active = false;
      for (const b of [...draft.blueBans, ...draft.redBans]) b.active = false;
      this.patchState({ draft });
      if (draft.timer <= 0) {
        this.stop();
      }
      return;
    }

    const step = TOURNAMENT_DRAFT_SEQUENCE[this._stepIndex];
    for (const p of [...draft.bluePicks, ...draft.redPicks]) p.active = false;
    for (const b of [...draft.blueBans, ...draft.redBans]) b.active = false;

    const isPhase2 = this._stepIndex >= 12;
    draft.activeSide = step.side;
    draft.stepIndex = this._stepIndex;
    draft.phase = `${step.side === 'blue' ? st.teams.blue.tag : st.teams.red.tag} ${
      step.type === 'ban'
        ? isPhase2
          ? 'BAN PHASE 2 // 第二轮禁用'
          : 'BAN PHASE 1 // 第一轮禁用'
        : isPhase2
          ? 'PICK PHASE 2 // 第二轮选用'
          : 'PICK PHASE 1 // 第一轮选用'
    }`;

    if (this._subTick === 0) {
      // 子阶段 0: 激活槽位 + 预选英雄A
      draft.timer = 27;
      if (step.type === 'ban') {
        const target = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
        target.active = true;
        target.championId = step.hover;
        target.completed = false;
      } else {
        const target = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
        target.active = true;
        target.championId = step.hover;
        target.championName = step.hoverName || step.hover;
        target.championTitle = '';
        target.locked = false;
      }
      this._subTick = 1;
    } else if (this._subTick === 1) {
      // 子阶段 1: 切换至最终想选的英雄 Hover
      draft.timer = 19;
      if (step.type === 'ban') {
        const target = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
        target.active = true;
        target.championId = step.lock;
        target.championName = step.name;
      } else {
        const target = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
        target.active = true;
        target.championId = step.champ;
        target.championName = step.title;
        target.championTitle = step.cn;
      }
      this._subTick = 2;
    } else {
      // 子阶段 2: 锁定英雄 (触发高光扫光动效)
      draft.timer = 14;
      if (step.type === 'ban') {
        const target = (step.side === 'blue' ? draft.blueBans : draft.redBans)[step.index];
        target.active = false;
        target.championId = step.lock;
        target.championName = step.name;
        target.completed = true;
      } else {
        const target = (step.side === 'blue' ? draft.bluePicks : draft.redPicks)[step.index];
        target.active = false;
        target.championId = step.champ;
        target.championName = step.title;
        target.championTitle = step.cn;
        target.locked = true;
      }
      this._subTick = 0;
      this._stepIndex++;
      if (this._stepIndex >= TOURNAMENT_DRAFT_SEQUENCE.length) {
        draft.timer = 15;
      }
    }

    this.patchState({ draft });
  }

  startObDemo() {
    this.stop();
    this.mode = 'ob';
    this._subTick = 0;

    this.patchState({
      activeScene: 'ob',
      simulator: { running: true, mode: 'ob' }
    });

    this._timer = setInterval(() => this._tickOb(), 1000);
  }

  _tickOb() {
    this._subTick++;
    const st = this.getState();
    const ig = JSON.parse(JSON.stringify(st.ingame));

    ig.gameTime += 1;

    // 模拟十名选手实时补刀、血蓝微幅波动与经济自然增长
    for (let i = 0; i < 5; i++) {
      const bp = ig.bluePlayers[i];
      const rp = ig.redPlayers[i];
      if (!bp || !rp) continue;

      bp.gold += Math.floor(14 + Math.random() * 24);
      rp.gold += Math.floor(13 + Math.random() * 22);

      if (this._subTick % 4 === i % 4 && i !== 4) {
        bp.cs += 1;
      }
      if (this._subTick % 4 === (i + 1) % 4 && i !== 4) {
        rp.cs += 1;
      }

      if (!bp.isDead) {
        bp.hpPercent = Math.max(38, Math.min(100, bp.hpPercent + Math.floor((Math.random() - 0.45) * 14)));
        bp.mpPercent = Math.max(25, Math.min(100, bp.mpPercent + Math.floor((Math.random() - 0.45) * 10)));
      }
      if (!rp.isDead) {
        rp.hpPercent = Math.max(32, Math.min(100, rp.hpPercent + Math.floor((Math.random() - 0.48) * 14)));
        rp.mpPercent = Math.max(25, Math.min(100, rp.mpPercent + Math.floor((Math.random() - 0.45) * 10)));
      }
    }

    if (ig.powerPlay && ig.powerPlay.active) {
      ig.powerPlay.remainingSec = Math.max(0, ig.powerPlay.remainingSec - 1);
      ig.powerPlay.goldSwing += Math.floor(18 + Math.random() * 28);
      if (ig.powerPlay.remainingSec <= 0) {
        ig.powerPlay.active = false;
      }
    }

    const now = Date.now();
    ig.liveFeed = Array.isArray(ig.liveFeed) ? ig.liveFeed.filter((x) => !x.expiresAt || x.expiresAt > now) : [];
    ig.itemAlerts = Array.isArray(ig.itemAlerts) ? ig.itemAlerts.filter((x) => !x.expiresAt || x.expiresAt > now) : [];
    if (ig.objectiveBanner && ig.objectiveBanner.expiresAt && ig.objectiveBanner.expiresAt <= now) {
      ig.objectiveBanner = null;
    }
    ig.recentItemFlash = ig.recentItemFlash || {};
    for (const k of Object.keys(ig.recentItemFlash)) {
      if (ig.recentItemFlash[k] <= now) delete ig.recentItemFlash[k];
    }

    // 模拟实时视野得分、成装播报、击杀多杀与中立资源转播
    if (this._subTick % 6 === 0) {
      const idx = (this._subTick / 6) % 5;
      if (ig.bluePlayers[idx]) ig.bluePlayers[idx].wardScore = Number(ig.bluePlayers[idx].wardScore || 15) + 1;
      if (ig.redPlayers[idx]) ig.redPlayers[idx].wardScore = Number(ig.redPlayers[idx].wardScore || 14) + 1;
    }

    if (this._subTick === 3) {
      // 模拟成装完成播报 + 格子扫光
      const bot = ig.bluePlayers[3];
      if (bot) {
        if (!bot.items.includes(3031)) {
          const emptyIdx = bot.items.indexOf(0);
          if (emptyIdx >= 0) bot.items[emptyIdx] = 3031;
        }
        ig.itemAlerts.unshift({
          id: `sim_item_${now}`,
          side: 'blue',
          roleIdx: 3,
          summonerName: bot.summonerName,
          championId: bot.championId,
          itemId: 3031,
          itemName: '无尽之刃',
          itemGold: 3400,
          createdAt: now,
          expiresAt: now + 6200
        });
        ig.recentItemFlash[`blue:3:3031`] = now + 3500;
      }
    } else if (this._subTick === 6) {
      // 模拟击杀 + 炼狱亚龙抢龙播报
      const jgl = ig.bluePlayers[1];
      const mid = ig.bluePlayers[2];
      const victim = ig.redPlayers[1];
      if (jgl && victim) {
        jgl.kills += 1;
        if (mid) mid.assists += 1;
        victim.deaths += 1;
        victim.isDead = true;
        victim.respawnTimer = 18;
        victim.hpPercent = 0;
        jgl.gold += 450;
        ig.liveFeed.unshift({
          id: `sim_kill_${now}`,
          kind: 'kill',
          side: 'blue',
          killerName: jgl.summonerName,
          killerChamp: jgl.championId,
          victimName: victim.summonerName,
          victimChamp: victim.championId,
          assisters: mid ? [{ name: mid.summonerName, champ: mid.championId }] : [],
          isFirstBlood: true,
          multikill: 0,
          createdAt: now,
          expiresAt: now + 6800
        });
        const objEv = {
          id: `sim_drake_${now}`,
          kind: 'objective',
          objCategory: 'dragon',
          objType: 'infernal',
          stolen: true,
          side: 'blue',
          killerName: jgl.summonerName,
          killerChamp: jgl.championId,
          createdAt: now,
          expiresAt: now + 7000
        };
        ig.liveFeed.unshift(objEv);
        ig.objectiveBanner = { ...objEv, expiresAt: now + 5800 };
      }
      ig.blueStats.dragons = ['ocean', 'cloud', 'infernal'];
      ig.dragonTimer = '4:58';
    } else if (this._subTick === 13) {
      // 模拟纳什男爵击杀 + Power Play
      const jgl = ig.bluePlayers[1];
      ig.blueStats.barons += 1;
      ig.baronTimer = '5:59';
      if (jgl) {
        const objEv = {
          id: `sim_baron_${now}`,
          kind: 'objective',
          objCategory: 'void',
          objType: 'baron',
          stolen: false,
          side: 'blue',
          killerName: jgl.summonerName,
          killerChamp: jgl.championId,
          createdAt: now,
          expiresAt: now + 7500
        };
        ig.liveFeed.unshift(objEv);
        ig.objectiveBanner = { ...objEv, expiresAt: now + 6200 };
      }
      ig.powerPlay = {
        active: true,
        side: 'blue',
        remainingSec: 179,
        goldSwing: 1525
      };
      ig.bluePlayers.forEach((p) => { p.gold += 300; });
    } else if (this._subTick === 25) {
      ig.redPlayers[2].kills += 2;
      ig.redPlayers[2].gold += 750;
      ig.bluePlayers[3].deaths += 1;
    } else if (this._subTick === 35) {
      ig.bluePlayers[3].kills += 2;
      ig.bluePlayers[3].gold += 850;
      ig.blueStats.towers = Math.min(11, ig.blueStats.towers + 1);
    }

    ig.blueStats.gold = ig.bluePlayers.reduce((s, p) => s + p.gold, 0);
    ig.redStats.gold = ig.redPlayers.reduce((s, p) => s + p.gold, 0);
    ig.blueStats.kills = ig.bluePlayers.reduce((s, p) => s + p.kills, 0);
    ig.redStats.kills = ig.redPlayers.reduce((s, p) => s + p.kills, 0);

    this.patchState({ ingame: ig });
  }
}

module.exports = { BroadcastSimulator };
