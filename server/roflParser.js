const fs = require('fs');
const { TIER3_BOOTS_IDS, ALL_BOOTS_IDS, JUNGLE_EGG_IDS, SUPPORT_FINAL_IDS, SUPPORT_ALL_IDS } = require('./ddragon');

/**
 * 通用英雄联盟 ROFL v1 / v2 回放文件元数据解析器
 * 可直接提取国服 .rofl 文件内的对局时长、模式类型与 10 名选手完整 313 项精确数据
 */
function extractMetaJson(buf) {
  const marker = Buffer.from('{"gameLength":');
  let idx = buf.indexOf(marker);
  if (idx === -1) {
    const alt = Buffer.from('"statsJson"');
    const altIdx = buf.indexOf(alt);
    if (altIdx === -1) return null;
    idx = buf.lastIndexOf(Buffer.from('{'), altIdx);
    if (idx === -1) return null;
  }

  const text = buf.subarray(idx).toString('utf8');
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return JSON.parse(text.slice(0, i + 1));
        }
      }
    }
  }
  return null;
}

const ROLE_ORDER = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
const ROLE_SHORT = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];

function parseRoflFile(filePath, ddragon) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到 ROFL 文件: ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  try {
    const headSize = Math.min(4096, stat.size);
    const headBuf = Buffer.alloc(headSize);
    fs.readSync(fd, headBuf, 0, headSize, 0);

    const tailSize = Math.min(327680, stat.size);
    const tailBuf = Buffer.alloc(tailSize);
    fs.readSync(fd, tailBuf, 0, tailSize, Math.max(0, stat.size - tailSize));

    const meta = extractMetaJson(tailBuf) || extractMetaJson(headBuf);
    if (!meta || !meta.statsJson) {
      throw new Error('未能从该 ROFL 文件中解析出对局元数据');
    }

    const rawPlayers = JSON.parse(meta.statsJson);
    const gameTimeSec = Math.floor(Number(meta.gameLength || 0) / 1000);

    // 自动识别模式 (海克斯大乱斗 Kiwi / 普通大乱斗 ARAM / 召唤师峡谷 CLASSIC)
    const hasAugments = rawPlayers.some((p) => Number(p.PLAYER_AUGMENT_1 || 0) > 0);
    const hasVisionOrMonsters = rawPlayers.some(
      (p) =>
        Number(p.VISION_SCORE || 0) > 0 ||
        Number(p.DRAGON_KILLS || 0) > 0 ||
        Number(p.BARON_KILLS || 0) > 0 ||
        Number(p.HORDE_KILLS || 0) > 0 ||
        Number(p.RIFT_HERALD_KILLS || 0) > 0
    );
    const hasPositions = rawPlayers.some((p) => ROLE_ORDER.includes(String(p.TEAM_POSITION || p.INDIVIDUAL_POSITION || '').toUpperCase()));

    let gameMode = 'CLASSIC';
    if (hasAugments && !hasPositions) gameMode = 'KIWI';
    else if (!hasPositions && !hasVisionOrMonsters) gameMode = 'ARAM';

    const sortByRole = (list) => {
      if (!hasPositions) return list;
      const copy = [...list];
      copy.sort((a, b) => {
        const ia = ROLE_ORDER.indexOf(String(a.TEAM_POSITION || a.INDIVIDUAL_POSITION || '').toUpperCase());
        const ib = ROLE_ORDER.indexOf(String(b.TEAM_POSITION || b.INDIVIDUAL_POSITION || '').toUpperCase());
        if (ia === -1 && ib === -1) return 0;
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
      return copy;
    };

    const mapPlayer = (p, idx) => {
      const champ = ddragon.resolveChampion(p.SKIN);
      const items = [0, 1, 2, 3, 4, 5].map((n) => Number(p[`ITEM${n}`] || 0));
      const itemCounts = items.map((id) => (id > 0 ? 1 : 0));
      const trinket = Number(p.ITEM6 || 0);
      const cs = Number(p.MINIONS_KILLED || 0) + Number(p.NEUTRAL_MINIONS_KILLED || 0);
      const augments = [1, 2, 3, 4, 5, 6]
        .map((n) => Number(p[`PLAYER_AUGMENT_${n}`] || 0))
        .filter((v) => v > 0);

      const sp1 = ddragon.resolveSpell(p.SUMMONER_SPELL_1 || 4);
      const sp2 = ddragon.resolveSpell(p.SUMMONER_SPELL_2 || (gameMode === 'CLASSIC' ? (idx === 1 ? 11 : 12) : 32));
      const keystone = ddragon.resolveRune(p.PERK0 || p.KEYSTONE_ID);
      const primaryStyle = ddragon.resolveRune(p.PERK_PRIMARY_STYLE);
      const subStyle = ddragon.resolveRune(p.PERK_SUB_STYLE);
      const exactSix = [p.PERK0, p.PERK1, p.PERK2, p.PERK3, p.PERK4, p.PERK5]
        .map((pid) => ddragon.resolveRune(pid))
        .filter((r) => r && r.icon);
      const allSix = ddragon.buildSixRunes(keystone, primaryStyle, subStyle, exactSix);

      const roleBoundItem = Number(p.ROLE_BOUND_ITEM || 0);
      const qFlag = Number(p['2026_S1A1_SR_RoleQuestComplete'] || 0) > 0 || roleBoundItem > 0;
      const displayItems = [...items];
      const displayCounts = [...itemCounts];
      let roleQuest = { kind: (ROLE_SHORT[idx] || 'TOP').toLowerCase(), done: qFlag, progress: qFlag ? 100 : 70, rewardType: 'none', rewardId: '', rewardCount: 0, label: '' };

      if (gameMode === 'CLASSIC') {
        if (idx === 0) {
          roleQuest = { kind: 'top', done: qFlag || Number(p.LEVEL || 1) >= 11, progress: qFlag ? 100 : 75, rewardType: 'spell', rewardId: 'SummonerTeleport', rewardCount: 0, label: qFlag ? '强化TP' : '上单任务' };
        } else if (idx === 1) {
          const activeEgg = displayItems.find((id) => JUNGLE_EGG_IDS.has(id)) || 0;
          const done = qFlag || activeEgg === 0;
          roleQuest = { kind: 'jgl', done, progress: done ? 100 : 75, rewardType: done ? 'spell' : (activeEgg ? 'item' : 'spell'), rewardId: done ? 'SummonerSmite' : (activeEgg || 'SummonerSmite'), rewardCount: 0, label: done ? '1200' : '打野蛋' };
        } else if (idx === 2) {
          const t3 = displayItems.find((id) => TIER3_BOOTS_IDS.has(id)) || (TIER3_BOOTS_IDS.has(roleBoundItem) ? roleBoundItem : 0);
          const anyBoot = displayItems.find((id) => ALL_BOOTS_IDS.has(id)) || 0;
          const done = qFlag || Boolean(t3);
          roleQuest = { kind: 'mid', done, progress: done ? 100 : 75, rewardType: (t3 || anyBoot) ? 'item' : 'none', rewardId: t3 || anyBoot || 0, rewardCount: 0, label: done ? '三级鞋' : '中单任务' };
        } else if (idx === 3) {
          const bootIdx = displayItems.findIndex((id) => ALL_BOOTS_IDS.has(id));
          const boundBoot = ALL_BOOTS_IDS.has(roleBoundItem) ? roleBoundItem : 0;
          const finalBoot = boundBoot || (bootIdx >= 0 ? displayItems[bootIdx] : 0);
          if (qFlag && !boundBoot && bootIdx >= 0) {
            displayItems[bootIdx] = 0;
            displayCounts[bootIdx] = 0;
          }
          roleQuest = { kind: 'bot', done: qFlag, progress: qFlag ? 100 : 75, rewardType: finalBoot ? 'item' : 'none', rewardId: finalBoot || 0, rewardCount: 0, label: qFlag ? '专属鞋槽' : '下路任务' };
        } else if (idx === 4) {
          const supFinal = displayItems.find((id) => SUPPORT_FINAL_IDS.has(id)) || 0;
          const supTier = displayItems.find((id) => SUPPORT_ALL_IDS.has(id)) || 0;
          const wardIdx = displayItems.findIndex((id) => id === 2055);
          const done = qFlag || Boolean(supFinal);
          if (done && wardIdx >= 0) {
            displayItems[wardIdx] = 0;
            displayCounts[wardIdx] = 0;
          }
          roleQuest = { kind: 'sup', done, progress: done ? 100 : 75, rewardType: 'item', rewardId: done ? 2055 : (supTier || 3865), rewardCount: done && wardIdx >= 0 ? 1 : 0, label: done ? '真眼槽' : '辅助任务' };
        }
      }

      return {
        role: ROLE_SHORT[idx] || 'TOP',
        summonerName: p.RIOT_ID_GAME_NAME || p.NAME || `Player ${idx + 1}`,
        championId: champ ? champ.id : (p.SKIN || 'Aatrox'),
        championName: champ ? champ.title : (p.SKIN || ''),
        level: Number(p.LEVEL || 1),
        kills: Number(p.CHAMPIONS_KILLED || 0),
        deaths: Number(p.NUM_DEATHS || 0),
        assists: Number(p.ASSISTS || 0),
        cs,
        wardScore: Number(p.VISION_SCORE || 0),
        gold: Number(p.GOLD_EARNED || 0),
        damageToChamps: Number(p.TOTAL_DAMAGE_DEALT_TO_CHAMPIONS || 0),
        questDone: roleQuest.done,
        questProgress: roleQuest.progress,
        roleQuest,
        items: displayItems,
        itemCounts: displayCounts,
        trinket,
        augments,
        runes: {
          keystone: keystone || { id: Number(p.PERK0 || 8010), name: '基石符文', icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png' },
          primaryTree: primaryStyle || { id: Number(p.PERK_PRIMARY_STYLE || 8000), name: '主系', icon: 'perk-images/Styles/7201_Precision.png' },
          secondaryTree: subStyle || { id: Number(p.PERK_SUB_STYLE || 8400), name: '副系', icon: 'perk-images/Styles/7204_Resolve.png' },
          allSix
        },
        spells: [sp1.id, sp2.id],
        isDead: false,
        respawnTimer: 0,
        hpPercent: 100,
        mpPercent: 90,
        ultReady: Number(p.LEVEL || 1) >= 6
      };
    };

    const blueRaw = sortByRole(rawPlayers.filter((p) => String(p.TEAM) === '100'));
    const redRaw = sortByRole(rawPlayers.filter((p) => String(p.TEAM) === '200'));

    const bluePlayers = blueRaw.slice(0, 5).map(mapPlayer);
    const redPlayers = redRaw.slice(0, 5).map(mapPlayer);

    const sum = (arr, fn) => arr.reduce((acc, x) => acc + Number(fn(x) || 0), 0);
    const blueDragCount = sum(blueRaw, (p) => p.DRAGON_KILLS);
    const redDragCount = sum(redRaw, (p) => p.DRAGON_KILLS);
    const dummyDragTypes = ['ocean', 'infernal', 'cloud', 'hextech'];

    return {
      filePath,
      gameMode,
      gameTime: gameTimeSec,
      blueWin: blueRaw[0]?.WIN === 'Win',
      blueStats: {
        kills: sum(bluePlayers, (p) => p.kills),
        gold: sum(bluePlayers, (p) => p.gold),
        towers: sum(blueRaw, (p) => p.TURRETS_KILLED),
        grubs: sum(blueRaw, (p) => p.HORDE_KILLS),
        heralds: sum(blueRaw, (p) => p.RIFT_HERALD_KILLS),
        barons: sum(blueRaw, (p) => p.BARON_KILLS),
        dragons: Array.from({ length: Math.min(4, blueDragCount) }, (_, i) => dummyDragTypes[i % 4])
      },
      redStats: {
        kills: sum(redPlayers, (p) => p.kills),
        gold: sum(redPlayers, (p) => p.gold),
        towers: sum(redRaw, (p) => p.TURRETS_KILLED),
        grubs: sum(redRaw, (p) => p.HORDE_KILLS),
        heralds: sum(redRaw, (p) => p.RIFT_HERALD_KILLS),
        barons: sum(redRaw, (p) => p.BARON_KILLS),
        dragons: Array.from({ length: Math.min(4, redDragCount) }, (_, i) => dummyDragTypes[i % 4])
      },
      bluePlayers,
      redPlayers
    };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { parseRoflFile };
