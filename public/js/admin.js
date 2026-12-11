(function () {
  const WB = window.WorldsBroadcast;
  document.getElementById('adminCrest').innerHTML = WB.DEFAULT_LEAGUE_EMBLEM_SVG;

  let latestState = null;
  let allChampions = [];
  let formInitialized = false;
  let toastTimer = null;

  function showToast(msg) {
    const el = document.getElementById('adminToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  async function postJson(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.json();
  }

  fetch('/api/champions')
    .then((r) => r.json())
    .then((data) => {
      allChampions = data.champions || [];
      const curDrake = String(st.ingame?.nextDragonType || 'elemental').toLowerCase();
    document.querySelectorAll('.dqb-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-drake') === curDrake);
    });

    renderChampionGrid();
    })
    .catch(() => {});

  function getUnavailableChampionSet(st) {
    const unavailable = new Set();
    if (!st) return unavailable;

    if (st.tournament?.fearlessEnabled && Array.isArray(st.fearlessGames)) {
      for (const g of st.fearlessGames) {
        for (const cid of [...(g.blue || []), ...(g.red || [])]) {
          if (cid) unavailable.add(cid.toLowerCase());
        }
      }
    }

    for (const b of [...(st.draft?.blueBans || []), ...(st.draft?.redBans || [])]) {
      if (b.completed && b.championId) unavailable.add(b.championId.toLowerCase());
    }
    for (const p of [...(st.draft?.bluePicks || []), ...(st.draft?.redPicks || [])]) {
      if (p.locked && p.championId) unavailable.add(p.championId.toLowerCase());
    }
    return unavailable;
  }

  let builtGridVersion = '';
  let lastGridStatusSig = '';
  const champBtnMap = new Map();

  function buildChampionGridOnce() {
    const grid = document.getElementById('champPickerGrid');
    if (!grid || !allChampions.length) return;
    const version = latestState?.ddragonVersion || '16.23.1';
    if (builtGridVersion === version && champBtnMap.size > 0) {
      updateChampionGridState();
      return;
    }
    builtGridVersion = version;
    champBtnMap.clear();

    const frag = document.createDocumentFragment();
    for (const c of allChampions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'champ-btn';
      btn.dataset.cid = c.id;
      btn.dataset.search = `${c.id} ${c.name || ''} ${c.title || ''}`.toLowerCase();
      btn.title = `${c.name} · ${c.title} (${c.id}) — 单击预选 / 双击直接锁定`;
      btn.innerHTML = `<img src="${WB.champSquareUrl(c.id, version)}" loading="lazy" decoding="async" alt="${c.title || ''}" /><span>${c.title || c.name}</span>`;
      champBtnMap.set(c.id.toLowerCase(), btn);
      frag.appendChild(btn);
    }
    grid.innerHTML = '';
    grid.appendChild(frag);
    applyChampionSearchFilter();
    updateChampionGridState(true);
  }

  function applyChampionSearchFilter() {
    const query = (document.getElementById('champSearchInput')?.value || '').trim().toLowerCase();
    for (const btn of champBtnMap.values()) {
      const match = !query || btn.dataset.search.includes(query);
      btn.style.display = match ? '' : 'none';
    }
  }

  function getActiveHoveredChampionId(st) {
    if (!st?.draft) return '';
    const activeSlot =
      [...(st.draft.blueBans || []), ...(st.draft.redBans || []), ...(st.draft.bluePicks || []), ...(st.draft.redPicks || [])]
        .find((x) => x && x.active && x.championId);
    return activeSlot ? String(activeSlot.championId).toLowerCase() : '';
  }

  function updateChampionGridState(force = false) {
    if (!champBtnMap.size) return;
    const unavailable = getUnavailableChampionSet(latestState);
    const activeCid = getActiveHoveredChampionId(latestState);
    const sig = `${activeCid}|${Array.from(unavailable).sort().join(',')}`;
    if (!force && sig === lastGridStatusSig) return;
    lastGridStatusSig = sig;

    for (const [cidLower, btn] of champBtnMap.entries()) {
      const isDis = unavailable.has(cidLower);
      if (btn.disabled !== isDis) btn.disabled = isDis;
      btn.classList.toggle('is-selected', !isDis && cidLower === activeCid);
    }
  }

  function renderChampionGrid() {
    buildChampionGridOnce();
  }

  document.getElementById('champSearchInput').addEventListener('input', applyChampionSearchFilter);

  document.getElementById('champPickerGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.champ-btn');
    if (!btn || btn.disabled) return;
    const championId = btn.dataset.cid;
    // 立即高亮反馈，绝不等待网络返回
    for (const b of champBtnMap.values()) b.classList.remove('is-selected');
    btn.classList.add('is-selected');
    postJson('/api/draft/manual-action', { action: 'hover', championId });
  });

  document.getElementById('champPickerGrid').addEventListener('dblclick', async (e) => {
    const btn = e.target.closest('.champ-btn');
    if (!btn || btn.disabled) return;
    const championId = btn.dataset.cid;
    await postJson('/api/draft/manual-action', { action: 'hover', championId });
    await postJson('/api/draft/manual-action', { action: 'lock' });
  });

  // 鼠标悬停英雄按钮时提前 150ms 预热国服原画与竖卡缓存，真正点击时实现 0ms 瞬切
  const warmedChamps = new Set();
  document.getElementById('champPickerGrid').addEventListener('mouseover', (e) => {
    const btn = e.target.closest('.champ-btn');
    if (!btn || btn.disabled) return;
    const cid = btn.dataset.cid;
    if (!cid || warmedChamps.has(cid)) return;
    warmedChamps.add(cid);
    fetch(`/api/warm-champ?id=${encodeURIComponent(cid)}`).catch(() => {});
  });

  // 实时赛制 (BO1 / BO3 / BO5) 与小局比分快捷控制
  function getFormatMaxWins(fmt) {
    const f = String(fmt || 'BO1').toUpperCase();
    return f === 'BO5' ? 3 : f === 'BO3' ? 2 : 1;
  }

  document.querySelectorAll('.sqb-bo-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!latestState) return;
      const fmt = btn.getAttribute('data-bo');
      const maxW = getFormatMaxWins(fmt);
      const bCur = Math.min(maxW, Number(latestState.teams?.blue?.score || 0));
      const rCur = Math.min(maxW, Number(latestState.teams?.red?.score || 0));
      postJson('/api/patch', {
        tournament: { format: fmt },
        teams: { blue: { score: bCur }, red: { score: rCur } }
      });
      showToast(`已切换赛制为 ${fmt}`);
    });
  });

  function stepTeamScore(side, delta) {
    if (!latestState) return;
    const fmt = latestState.tournament?.format || 'BO5';
    const maxW = getFormatMaxWins(fmt);
    const cur = Number(latestState.teams?.[side]?.score || 0);
    const next = Math.max(0, Math.min(maxW, cur + delta));
    if (next === cur) return;
    const otherSide = side === 'blue' ? 'red' : 'blue';
    const otherScore = Number(latestState.teams?.[otherSide]?.score || 0);
    const gameNum = Math.min(maxW * 2 - 1, next + otherScore + 1);
    postJson('/api/patch', {
      teams: { [side]: { score: next } },
      tournament: { gameNumber: gameNum }
    });
  }

  document.getElementById('btnBlueScorePlus').addEventListener('click', () => stepTeamScore('blue', 1));
  document.getElementById('btnBlueScoreMinus').addEventListener('click', () => stepTeamScore('blue', -1));
  document.getElementById('btnRedScorePlus').addEventListener('click', () => stepTeamScore('red', 1));
  document.getElementById('btnRedScoreMinus').addEventListener('click', () => stepTeamScore('red', -1));
  document.getElementById('btnResetSeriesScore').addEventListener('click', () => {
    postJson('/api/patch', {
      teams: { blue: { score: 0 }, red: { score: 0 } },
      tournament: { gameNumber: 1 }
    });
    showToast('已重置本场小局比分为 0 : 0');
  });

  document.querySelectorAll('.dqb-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const drake = btn.getAttribute('data-drake') || 'elemental';
      postJson('/api/patch', { ingame: { nextDragonType: drake } });
      showToast(drake === 'elemental' ? '小龙图标已恢复自动识别' : `已切换当前小龙为 ${btn.title}`);
    });
  });

  document.getElementById('btnManualBlueDrake')?.addEventListener('click', () => {
    const cur = latestState?.ingame?.nextDragonType || 'infernal';
    postJson('/api/patch', { manualDragonKillSide: 'blue', manualDragonType: cur });
    showToast('已补记蓝方小龙并启动下条龙 5:00 倒计时');
  });

  document.getElementById('btnManualRedDrake')?.addEventListener('click', () => {
    const cur = latestState?.ingame?.nextDragonType || 'infernal';
    postJson('/api/patch', { manualDragonKillSide: 'red', manualDragonType: cur });
    showToast('已补记红方小龙并启动下条龙 5:00 倒计时');
  });

  // 手动 BP 控场
  document.getElementById('btnDraftReset').addEventListener('click', async () => {
    await postJson('/api/draft/manual-action', { action: 'reset' });
    showToast('已开启新一局 20 步 BP');
  });
  document.getElementById('btnDraftPrev').addEventListener('click', () =>
    postJson('/api/draft/manual-action', { action: 'prev' })
  );
  document.getElementById('btnDraftTimer').addEventListener('click', () =>
    postJson('/api/draft/manual-action', { action: 'toggleTimer' })
  );
  document.getElementById('btnDraftLock').addEventListener('click', () =>
    postJson('/api/draft/manual-action', { action: 'lock' })
  );

  // 无畏征召操作
  document.getElementById('chkFearless').addEventListener('change', (e) => {
    postJson('/api/patch', { tournament: { fearlessEnabled: e.target.checked } });
  });
  document.getElementById('btnArchiveFearless').addEventListener('click', async () => {
    await postJson('/api/fearless/record-current');
    showToast('已归档本局 10 名英雄至无畏池');
  });
  document.getElementById('btnClearFearless').addEventListener('click', async () => {
    await postJson('/api/fearless/clear');
    showToast('已清空无畏征召池');
  });

  // 模拟器测试
  document.getElementById('btnSimBp').addEventListener('click', async () => {
    await postJson('/api/simulator', { action: 'bp' });
    showToast('正在测试完整 20 步 BP 动效');
  });
  document.getElementById('btnSimOb').addEventListener('click', async () => {
    await postJson('/api/simulator', { action: 'ob' });
    showToast('正在测试局内 OB 实时数据同步');
  });
  document.getElementById('btnSimStop').addEventListener('click', async () => {
    await postJson('/api/simulator', { action: 'stop' });
    showToast('已停止模拟数据');
  });

  // 复制 OBS 地址
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = `${window.location.origin}${btn.getAttribute('data-copy')}`;
      navigator.clipboard.writeText(url).then(() => {
        showToast(`已复制 OBS 浏览器源: ${url} (宽高设为 1920×1080)`);
      });
    });
  });

  // 上半屏无镜头模式切换
  document.getElementById('selBpUpperQuick').addEventListener('change', (e) => {
    postJson('/api/patch', { theme: { bpUpperMode: e.target.value } });
    showToast('已切换 BP 上半屏呈现模式');
  });

  document.getElementById('btnCycleRunes').addEventListener('click', () => {
    if (!latestState) return;
    const cur = latestState.obOptions?.showRunesMode || 'auto';
    const next = cur === 'auto' ? 'show' : cur === 'show' ? 'hide' : 'auto';
    postJson('/api/patch', { obOptions: { showRunesMode: next } });
    const labelMap = { auto: '开局底栏6格自动展示 (0:00~0:55 丝滑切装备)', show: '底栏6格展开符文', hide: '始终显示装备栏' };
    showToast(`符文展示模式: ${labelMap[next]}`);
  });

  document.getElementById('btnToggleGoldGraph').addEventListener('click', () => {
    if (!latestState) return;
    postJson('/api/patch', { obOptions: { showGoldGraph: !latestState.obOptions?.showGoldGraph } });
  });

  document.getElementById('btnToggleMetric').addEventListener('click', () => {
    if (!latestState) return;
    const next = latestState.obOptions?.centerMetric === 'csDiff' ? 'goldDiff' : 'csDiff';
    postJson('/api/patch', { obOptions: { centerMetric: next } });
    showToast(next === 'goldDiff' ? '中央对位列: 对位经济差' : '中央对位列: 对位补刀差');
  });

  // 国服客户端路径绑定
  document.getElementById('btnSaveClientDir').addEventListener('click', async () => {
    const dir = document.getElementById('customClientDirInput').value.trim();
    await postJson('/api/connector', { customClientDir: dir });
    showToast('已绑定国服 LeagueClient 路径');
  });

  // 专属品牌与主题保存
  document.getElementById('btnApplyTheme').addEventListener('click', async () => {
    await postJson('/api/patch', {
      theme: {
        brandMark: document.getElementById('inpBrandMark').value.trim(),
        brandTitle: document.getElementById('inpBrandTitle').value.trim(),
        brandLogoUrl: document.getElementById('inpBrandLogoUrl').value.trim(),
        blueColor: document.getElementById('inpBlueColor').value,
        redColor: document.getElementById('inpRedColor').value,
        showBrandLogo: document.getElementById('chkShowBrandLogo').checked,
        showCoaches: document.getElementById('chkShowCoaches').checked
      }
    });
    showToast('专属品牌与主题配色已保存');
  });

  ['chkShowBrandLogo', 'chkShowCoaches'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      postJson('/api/patch', {
        theme: {
          showBrandLogo: document.getElementById('chkShowBrandLogo').checked,
          showCoaches: document.getElementById('chkShowCoaches').checked
        }
      });
    });
  });

  // 对局信息与换边
  document.getElementById('btnSwapSides').addEventListener('click', async () => {
    await postJson('/api/swap-sides');
    formInitialized = false;
    showToast('已完成红蓝双方换边');
  });

  document.getElementById('btnApplyTournament').addEventListener('click', async () => {
    await postJson('/api/patch', {
      tournament: {
        title: document.getElementById('inpEventTitle').value.trim(),
        patch: document.getElementById('inpPatch').value.trim(),
        format: document.getElementById('selFormat').value,
        gameNumber: Number(document.getElementById('inpGameNum').value || 1)
      }
    });
    showToast('对局信息已更新并自动保存');
  });

  document.getElementById('btnApplyTeams').addEventListener('click', async () => {
    await postJson('/api/patch', {
      teams: {
        blue: {
          tag: document.getElementById('bTag').value.trim(),
          name: document.getElementById('bName').value.trim(),
          region: document.getElementById('bRegion').value.trim(),
          coach: document.getElementById('bCoach').value.trim(),
          score: Number(document.getElementById('bScore').value || 0),
          logoText: document.getElementById('bTag').value.trim(),
          logoUrl: document.getElementById('bLogoUrl').value.trim(),
          players: [0, 1, 2, 3, 4].map((i) => document.getElementById(`bP${i}`).value.trim())
        },
        red: {
          tag: document.getElementById('rTag').value.trim(),
          name: document.getElementById('rName').value.trim(),
          region: document.getElementById('rRegion').value.trim(),
          coach: document.getElementById('rCoach').value.trim(),
          score: Number(document.getElementById('rScore').value || 0),
          logoText: document.getElementById('rTag').value.trim(),
          logoUrl: document.getElementById('rLogoUrl').value.trim(),
          players: [0, 1, 2, 3, 4].map((i) => document.getElementById(`rP${i}`).value.trim())
        }
      }
    });
    showToast('双方战队与名单已保存');
  });

  // OB 模块显示与尺寸缩放滑块
  ['chkObTop', 'chkObObj', 'chkObBottom', 'chkObFeed', 'chkObItems', 'chkCornerStage', 'chkObsTransparent'].forEach((id) => {
    document.getElementById(id).addEventListener('change', () => {
      postJson('/api/patch', {
        obsTransparent: document.getElementById('chkObsTransparent').checked,
        obOptions: {
          showTopScorebug: document.getElementById('chkObTop').checked,
          showObjectives: document.getElementById('chkObObj').checked,
          showBottomDock: document.getElementById('chkObBottom').checked,
          showLiveFeed: document.getElementById('chkObFeed').checked,
          showItemAlerts: document.getElementById('chkObItems').checked,
          showCornerStageTag: document.getElementById('chkCornerStage').checked
        }
      });
    });
  });

  document.getElementById('rngPanelOpacity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('lblPanelOpacity').textContent = `${v}%`;
    postJson('/api/patch', { theme: { panelOpacity: Number((v / 100).toFixed(2)) } });
  });

  document.getElementById('rngTopScale').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('lblTopScale').textContent = `${v}%`;
    postJson('/api/patch', { theme: { obTopScale: v } });
  });

  document.getElementById('rngBottomScale').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('lblBottomScale').textContent = `${v}%`;
    postJson('/api/patch', { theme: { obBottomScale: v } });
  });

  document.getElementById('rngBottomOffset').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    document.getElementById('lblBottomOffset').textContent = `${v}px`;
    postJson('/api/patch', { theme: { obBottomOffset: v } });
  });

  document.getElementById('selGameMode').addEventListener('change', (e) => {
    postJson('/api/patch', { ingame: { gameMode: e.target.value } });
    showToast(e.target.value === 'CLASSIC' ? '已切换为: 召唤师峡谷完整布局' : '已切换为: 大乱斗精简自适应布局');
  });

  document.getElementById('btnLoadRofl').addEventListener('click', async () => {
    const filePath = document.getElementById('inpRoflPath').value.trim();
    const res = await postJson('/api/rofl/load', { filePath, openDamagePanel: false });
    if (res.ok) {
      showToast(`已载入 ROFL 战绩数据 (${res.gameMode})`);
    } else {
      showToast(`载入失败: ${res.error || '请检查文件路径'}`);
    }
  });

  document.getElementById('selVoidMonster').addEventListener('change', (e) => {
    postJson('/api/patch', { ingame: { voidMonsterOverride: e.target.value } });
  });

  document.getElementById('selNextDragon').addEventListener('change', (e) => {
    postJson('/api/patch', { ingame: { nextDragonType: e.target.value } });
  });

  document.getElementById('btnToggleVoidSpawned').addEventListener('click', () => {
    if (!latestState) return;
    const cur = latestState.ingame?.baronTimer;
    const next = cur === 'ALIVE' ? '4:28' : 'ALIVE';
    postJson('/api/patch', { ingame: { baronTimer: next } });
  });

  document.getElementById('btnToggleDrakeSpawned').addEventListener('click', () => {
    if (!latestState) return;
    const cur = latestState.ingame?.dragonTimer;
    const next = cur === 'ALIVE' ? '0:51' : 'ALIVE';
    postJson('/api/patch', { ingame: { dragonTimer: next } });
  });

  function syncFormInputs(st) {
    const th = st.theme || {};
    document.getElementById('inpBrandMark').value = th.brandMark ?? 'S16';
    document.getElementById('inpBrandTitle').value = th.brandTitle ?? '';
    document.getElementById('inpBrandLogoUrl').value = th.brandLogoUrl ?? '';
    document.getElementById('inpBlueColor').value = th.blueColor || '#009dff';
    document.getElementById('inpRedColor').value = th.redColor || '#e52d27';
    document.getElementById('chkShowBrandLogo').checked = th.showBrandLogo !== false;
    document.getElementById('chkShowCoaches').checked = th.showCoaches !== false;
    document.getElementById('selBpUpperQuick').value = th.bpUpperMode || 'splash';
    document.getElementById('selVoidMonster').value = st.ingame?.voidMonsterOverride || '';
    document.getElementById('selNextDragon').value = st.ingame?.nextDragonType || 'infernal';

    const topS = Number(th.obTopScale || 100);
    const botS = Number(th.obBottomScale || 100);
    const botOff = Number(th.obBottomOffset || 0);
    const opPct = Math.round(Number(th.panelOpacity ?? 0.78) * 100);
    document.getElementById('rngPanelOpacity').value = opPct;
    document.getElementById('lblPanelOpacity').textContent = `${opPct}%`;
    document.getElementById('rngTopScale').value = topS;
    document.getElementById('lblTopScale').textContent = `${topS}%`;
    document.getElementById('rngBottomScale').value = botS;
    document.getElementById('lblBottomScale').textContent = `${botS}%`;
    document.getElementById('rngBottomOffset').value = botOff;
    document.getElementById('lblBottomOffset').textContent = `${botOff}px`;
    document.getElementById('selGameMode').value = st.ingame?.gameMode === 'CLASSIC' ? 'CLASSIC' : 'KIWI';

    document.getElementById('inpEventTitle').value = st.tournament.title || '';
    document.getElementById('inpPatch').value = st.tournament.patch || '';
    document.getElementById('selFormat').value = st.tournament.format || 'BO5';
    document.getElementById('inpGameNum').value = st.tournament.gameNumber || 1;

    const opts = st.obOptions || {};
    document.getElementById('chkObTop').checked = opts.showTopScorebug !== false;
    document.getElementById('chkObObj').checked = opts.showObjectives !== false;
    document.getElementById('chkObBottom').checked = opts.showBottomDock !== false;
    document.getElementById('chkObFeed').checked = opts.showLiveFeed !== false;
    document.getElementById('chkObItems').checked = opts.showItemAlerts !== false;
    document.getElementById('chkCornerStage').checked = Boolean(opts.showCornerStageTag);

    const b = st.teams.blue;
    document.getElementById('bTag').value = b.tag || '';
    document.getElementById('bName').value = b.name || '';
    document.getElementById('bRegion').value = b.region || '';
    document.getElementById('bCoach').value = b.coach || '';
    document.getElementById('bScore').value = b.score ?? 0;
    document.getElementById('bLogoUrl').value = b.logoUrl || '';
    (b.players || []).forEach((p, i) => {
      const el = document.getElementById(`bP${i}`);
      if (el) el.value = p;
    });

    const r = st.teams.red;
    document.getElementById('rTag').value = r.tag || '';
    document.getElementById('rName').value = r.name || '';
    document.getElementById('rRegion').value = r.region || '';
    document.getElementById('rCoach').value = r.coach || '';
    document.getElementById('rScore').value = r.score ?? 0;
    document.getElementById('rLogoUrl').value = r.logoUrl || '';
    (r.players || []).forEach((p, i) => {
      const el = document.getElementById(`rP${i}`);
      if (el) el.value = p;
    });
  }

  WB.connectStateStream((st) => {
    latestState = st;
    if (!formInitialized) {
      syncFormInputs(st);
      formInitialized = true;
    }

    const conn = st.connector || {};
    const runesMode = st.obOptions?.showRunesMode || 'auto';
    const runesBtn = document.getElementById('btnCycleRunes');
    if (runesBtn) {
      const txtMap = { auto: '符文展示: 开局自动', show: '符文展示: 展开中', hide: '符文展示: 已隐藏' };
      runesBtn.textContent = txtMap[runesMode] || '符文展示: 开局自动';
    }
    const metricBtn = document.getElementById('btnToggleMetric');
    if (metricBtn) {
      metricBtn.textContent = st.obOptions?.centerMetric === 'csDiff' ? '中央列: 对位补刀差' : '中央列: 对位经济差';
    }
    const lcuPill = document.getElementById('lcuStatusPill');
    const gamePill = document.getElementById('gameStatusPill');
    lcuPill.className = `conn-pill ${conn.lcuConnected ? 'ok' : conn.needAdminHint ? 'warn' : ''}`;
    document.getElementById('lcuStatusTxt').textContent = conn.lcuConnected
      ? `LCU 大厅: 已连接 (${conn.lcuPort})`
      : conn.needAdminHint
        ? 'LCU 大厅: 需管理员权限'
        : 'LCU 大厅: 未运行';

    gamePill.className = `conn-pill ${conn.inGameConnected ? 'ok' : ''}`;
    document.getElementById('gameStatusTxt').textContent = conn.inGameConnected
      ? '2999 局内: 实时同步中'
      : '2999 局内: 等待对局';

    const notice = document.getElementById('connectorNotice');
    notice.classList.toggle('admin-warn', Boolean(conn.needAdminHint));
    document.getElementById('connectorMsg').textContent = conn.lastMessage || '';

    document.getElementById('btnSimStop').classList.toggle('hidden', !st.simulator?.running);
    document.getElementById('adminDraftPhase').textContent = `${st.draft?.phase || 'DRAFT'} (${st.draft?.timer || 0}s)`;
    document.getElementById('chkFearless').checked = Boolean(st.tournament?.fearlessEnabled);
    document.getElementById('chkObsTransparent').checked = Boolean(st.obsTransparent);
    if (st.theme?.bpUpperMode) {
      document.getElementById('selBpUpperQuick').value = st.theme.bpUpperMode;
    }

    // 同步顶部实时赛制与小局比分快捷条 + 表单数值
    const curFmt = String(st.tournament?.format || 'BO5').toUpperCase();
    const maxW = getFormatMaxWins(curFmt);
    const bSc = Math.max(0, Math.min(maxW, Number(st.teams?.blue?.score || 0)));
    const rSc = Math.max(0, Math.min(maxW, Number(st.teams?.red?.score || 0)));
    document.querySelectorAll('.sqb-bo-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-bo') === curFmt);
    });
    const sqbBlueTag = document.getElementById('sqbBlueTag');
    const sqbRedTag = document.getElementById('sqbRedTag');
    if (sqbBlueTag) sqbBlueTag.textContent = st.teams?.blue?.tag || 'BLUE';
    if (sqbRedTag) sqbRedTag.textContent = st.teams?.red?.tag || 'RED';
    const sqbBlueScore = document.getElementById('sqbBlueScore');
    const sqbRedScore = document.getElementById('sqbRedScore');
    if (sqbBlueScore) sqbBlueScore.textContent = String(bSc);
    if (sqbRedScore) sqbRedScore.textContent = String(rSc);
    const sqbStatus = document.getElementById('sqbSeriesStatus');
    if (sqbStatus) {
      if (bSc >= maxW) sqbStatus.textContent = `${st.teams?.blue?.tag || 'BLUE'} 获胜！`;
      else if (rSc >= maxW) sqbStatus.textContent = `${st.teams?.red?.tag || 'RED'} 获胜！`;
      else sqbStatus.textContent = curFmt === 'BO1' ? 'BO1 · 单局决胜' : `${curFmt} · ${maxW} 胜制`;
    }
    const selFmtEl = document.getElementById('selFormat');
    if (selFmtEl && document.activeElement !== selFmtEl) selFmtEl.value = curFmt;
    const bScoreEl = document.getElementById('bScore');
    if (bScoreEl && document.activeElement !== bScoreEl) bScoreEl.value = bSc;
    const rScoreEl = document.getElementById('rScore');
    if (rScoreEl && document.activeElement !== rScoreEl) rScoreEl.value = rSc;

    const curDrake = String(st.ingame?.nextDragonType || 'elemental').toLowerCase();
    document.querySelectorAll('.dqb-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-drake') === curDrake);
    });

    renderChampionGrid();
  });
})();
