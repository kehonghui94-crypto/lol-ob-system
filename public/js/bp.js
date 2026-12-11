(function () {
  const WB = window.WorldsBroadcast;
  const params = new URLSearchParams(window.location.search);
  const forceObsTransparent = params.get('obs') === '1';

  const canvas = document.getElementById('bpCanvas');
  WB.fitBroadcastCanvas(canvas);

  const ROLES = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];

  function createBanRow(containerId) {
    const wrap = document.getElementById(containerId);
    wrap.innerHTML = '';
    return Array.from({ length: 5 }, () => {
      const el = document.createElement('div');
      el.className = 'ban-box';
      el.innerHTML = `
        <div class="ban-half ban-half-top"><img class="ban-img-top" alt="" /></div>
        <div class="ban-half ban-half-bot"><img class="ban-img-bot" alt="" /></div>
        <svg class="ban-shatter-svg" viewBox="0 0 60 60" aria-hidden="true">
          <line class="crack-shadow" x1="0" y1="0" x2="60" y2="60" />
          <line class="crack-main" x1="0" y1="0" x2="60" y2="60" />
        </svg>
        <div class="ban-slash-flash"></div>
      `;
      wrap.appendChild(el);
      return {
        el,
        imgTop: el.querySelector('.ban-img-top'),
        imgBot: el.querySelector('.ban-img-bot'),
        lastChamp: null,
        wasCompleted: false
      };
    });
  }

  // 选人卡去掉召唤师技能，仅保留全幅立绘 + 放大左对齐竖排选手 ID + 大号白色分路图标
  function createPickCards(containerId) {
    const wrap = document.getElementById(containerId);
    wrap.innerHTML = '';
    return ROLES.map((role) => {
      const el = document.createElement('div');
      el.className = 'pick-card';
      el.innerHTML = `
        <img class="card-splash" alt="" />
        <div class="card-bottom-fade"></div>
        <div class="card-lock-flash"></div>
        <div class="card-vertical-ign"></div>
        <div class="card-role-icon">${WB.roleSvg(role)}</div>
      `;
      wrap.appendChild(el);
      return {
        el,
        splash: el.querySelector('.card-splash'),
        ign: el.querySelector('.card-vertical-ign'),
        lastChamp: null,
        wasLocked: false
      };
    });
  }

  const blueBanViews = createBanRow('blueBanRow');
  const redBanViews = createBanRow('redBanRow');
  const bluePickViews = createPickCards('bluePicksStrip');
  const redPickViews = createPickCards('redPicksStrip');

  let lastFearlessHash = '';
  let lastUpperSplashChamp = '';
  let splashLoadSeq = 0;

  // =====================================================================
  // 60fps 丝滑纯白烧绳子倒计时插值引擎 (彻底根除 1 秒一跳的卡顿感)
  // =====================================================================
  const fuseRail = document.getElementById('draftFuseRail');
  const fuseLeft = document.getElementById('fuseCordLeft');
  const fuseRight = document.getElementById('fuseCordRight');

  const fuseState = {
    displaySec: 30,
    targetSec: 30,
    maxSec: 30,
    lastSyncPerf: performance.now(),
    lastRawTimer: -1,
    lastStepSig: '',
    isActivelyTicking: false,
    speedFactor: 1.0
  };

  function syncFuseFromDraft(draft, isSimRunning) {
    const rawTimer = Math.max(0, Number(draft.timer ?? 0));
    const maxSec = Math.max(1, Number(draft.maxTimer || 30));
    const stepSig = `${draft.stepIndex ?? ''}_${draft.activeSide ?? ''}_${draft.phase ?? ''}`;
    const now = performance.now();

    fuseState.maxSec = maxSec;

    if (stepSig !== fuseState.lastStepSig || rawTimer > fuseState.lastRawTimer + 1) {
      // 新回合开始或倒计时重置：平滑对齐到新起始点
      fuseState.lastStepSig = stepSig;
      fuseState.displaySec = rawTimer;
      fuseState.targetSec = rawTimer;
      fuseState.lastSyncPerf = now;
      fuseState.isActivelyTicking = Boolean(draft.manualCountdownActive || isSimRunning || rawTimer < maxSec);
      fuseState.speedFactor = isSimRunning ? 2.8 : 1.0;
    } else if (rawTimer !== fuseState.lastRawTimer) {
      // 同回合读秒下降：计算真实流速，保证零卡顿、零回弹
      const dtSec = Math.max(0.25, (now - fuseState.lastSyncPerf) / 1000);
      const drop = Math.max(0, fuseState.lastRawTimer - rawTimer);
      if (drop > 0) {
        fuseState.speedFactor = Math.min(8, Math.max(0.6, drop / dtSec));
        fuseState.isActivelyTicking = true;
      }
      fuseState.targetSec = rawTimer;
      fuseState.lastSyncPerf = now;
      // 仅当偏差超过 1.2s 时轻柔校准，防止画面跳变
      if (Math.abs(fuseState.displaySec - rawTimer) > 1.2) {
        fuseState.displaySec = rawTimer;
      }
    } else if (rawTimer === 0) {
      fuseState.isActivelyTicking = false;
      fuseState.displaySec = 0;
    } else if (!draft.manualCountdownActive && !isSimRunning && (now - fuseState.lastSyncPerf) > 2200) {
      // 超过 2.2 秒未变化则判定为暂停状态
      fuseState.isActivelyTicking = false;
    }

    fuseState.lastRawTimer = rawTimer;
  }

  let lastRafPerf = performance.now();
  function animateFuseLoop(now) {
    const dt = Math.min(0.1, (now - lastRafPerf) / 1000);
    lastRafPerf = now;

    if (fuseState.isActivelyTicking && fuseState.displaySec > 0) {
      // 向 targetSec 之下丝滑持续燃烧 (最多超前 targetSec 0.95 秒避免停顿等待下次心跳)
      const floorClamp = Math.max(0, fuseState.targetSec - 0.95 * fuseState.speedFactor);
      fuseState.displaySec = Math.max(floorClamp, fuseState.displaySec - dt * fuseState.speedFactor);
    }

    const pct = Math.max(0, Math.min(100, (fuseState.displaySec / fuseState.maxSec) * 100));
    const widthStr = `${pct.toFixed(3)}%`;
    fuseLeft.style.width = widthStr;
    fuseRight.style.width = widthStr;

    const burning = fuseState.isActivelyTicking && pct > 0.2;
    fuseRail.classList.toggle('is-burning', burning);
    fuseRail.classList.toggle('is-urgent', burning && fuseState.displaySec <= 10);

    requestAnimationFrame(animateFuseLoop);
  }
  requestAnimationFrame(animateFuseLoop);

  function renderLogo(elId, team) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (team.logoUrl) {
      el.classList.add('has-img');
      el.innerHTML = `<img src="${team.logoUrl}" alt="${team.tag}" />`;
    } else {
      el.classList.remove('has-img');
      el.textContent = team.logoText || team.tag;
    }
  }

  function updateBans(views, list, version) {
    for (let i = 0; i < 5; i++) {
      const v = views[i];
      const d = (list && list[i]) || {};
      const cid = d.championId || null;
      const completed = Boolean(d.completed && cid);
      v.el.classList.toggle('has-champ', Boolean(cid));
      v.el.classList.toggle('is-completed', completed);
      v.el.classList.toggle('is-active', Boolean(d.active));

      if (completed && !v.wasCompleted) {
        v.el.classList.remove('just-banned');
        void v.el.offsetWidth;
        v.el.classList.add('just-banned');
      }
      v.wasCompleted = completed;

      if (cid !== v.lastChamp) {
        v.lastChamp = cid;
        const url = cid ? WB.champSquareUrl(cid, version) : '';
        v.imgTop.src = url;
        v.imgBot.src = url;
      }
    }
  }

  function escapeHtmlChar(ch) {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return ch;
  }

  // 将选手 ID 使用经典大气衬线字体按正立大写字符从上往下排版、底部下对齐，超长自动紧凑并截断为 "..."
  function renderVerticalPlayerName(el, rawName) {
    const clean = String(rawName || '').trim().toUpperCase();
    if (el._lastRawIgn === clean) return;
    el._lastRawIgn = clean;
    el.title = clean;

    const chars = Array.from(clean);
    const isCjk = (c) => /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(c);
    const visualUnits = chars.reduce((sum, c) => sum + (c === ' ' ? 0.4 : isCjk(c) ? 1.06 : 0.98), 0);
    const compact = visualUnits > 8.5;
    el.classList.toggle('is-compact', compact);

    const maxBudgetPx = 268;
    const cjkH = compact ? 20.0 : 23.5;
    const latinH = compact ? 19.2 : 22.8;
    const spaceH = 8;
    const ellipsisH = 17;

    const heights = chars.map((c) => (c === ' ' ? spaceH : isCjk(c) ? cjkH : latinH));
    const totalH = heights.reduce((a, b) => a + b, 0);

    let visibleCount = chars.length;
    let truncated = false;
    if (totalH > maxBudgetPx) {
      truncated = true;
      let acc = 0;
      visibleCount = 0;
      for (let i = 0; i < chars.length; i++) {
        if (acc + heights[i] + ellipsisH > maxBudgetPx) break;
        acc += heights[i];
        visibleCount++;
      }
    }

    let html = '';
    for (let i = 0; i < visibleCount; i++) {
      const ch = chars[i];
      if (ch === ' ') {
        html += '<span class="ign-ch is-space"> </span>';
      } else {
        html += `<span class="ign-ch">${escapeHtmlChar(ch)}</span>`;
      }
    }
    if (truncated) {
      html += '<span class="ign-ellipsis">...</span>';
    }
    el.innerHTML = html;
  }

  function updatePicks(views, list) {
    let activePick = null;
    for (let i = 0; i < 5; i++) {
      const v = views[i];
      const d = (list && list[i]) || {};
      const cid = d.championId || null;
      const locked = Boolean(d.locked && cid);

      v.el.classList.toggle('has-champ', Boolean(cid));
      v.el.classList.toggle('is-active', Boolean(d.active));
      v.el.classList.toggle('is-locked', locked);

      if (d.active && cid) activePick = d;

      if (cid !== v.lastChamp) {
        v.lastChamp = cid;
        v.splash.src = cid ? WB.champLoadingUrl(cid) : '';
      }

      if (locked && !v.wasLocked) {
        v.el.classList.remove('just-locked');
        void v.el.offsetWidth;
        v.el.classList.add('just-locked');
      }
      v.wasLocked = locked;

      renderVerticalPlayerName(v.ign, d.summonerName || `P${i + 1}`);
    }
    return activePick;
  }

  // 生成「上蓝下红 + 按五路对齐」的全局无畏征召矩阵 HTML
  function buildFearlessMatrixHtml(games, version, blueTag, redTag) {
    return games
      .map((g) => {
        const bList = Array.isArray(g.blue) ? g.blue : [];
        const rList = Array.isArray(g.red) ? g.red : [];

        const roleHeaders = ROLES.map(
          (r) => `<span class="fm-role-mini" title="${r}">${WB.roleSvg(r)}</span>`
        ).join('');

        const blueTiles = [0, 1, 2, 3, 4]
          .map((idx) => {
            const cid = bList[idx];
            return cid
              ? `<div class="fm-champ-tile tile-blue" title="${blueTag} ${ROLES[idx]}: ${cid}"><img src="${WB.champSquareUrl(cid, version)}" alt="${cid}" /></div>`
              : `<div class="fm-champ-tile tile-blue"></div>`;
          })
          .join('');

        const redTiles = [0, 1, 2, 3, 4]
          .map((idx) => {
            const cid = rList[idx];
            return cid
              ? `<div class="fm-champ-tile tile-red" title="${redTag} ${ROLES[idx]}: ${cid}"><img src="${WB.champSquareUrl(cid, version)}" alt="${cid}" /></div>`
              : `<div class="fm-champ-tile tile-red"></div>`;
          })
          .join('');

        return `
          <div class="fm-game-col">
            <div class="fm-game-head">
              <span class="fm-g-label">G${g.game}</span>
              ${roleHeaders}
            </div>
            <div class="fm-lane-row">
              <span class="fm-row-mark is-blue">B</span>
              ${blueTiles}
            </div>
            <div class="fm-lane-row">
              <span class="fm-row-mark is-red">R</span>
              ${redTiles}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderState(st) {
    if (!st) return;
    const version = st.ddragonVersion || '16.23.1';
    const theme = st.theme || {};
    // 始终尊重导播台「上半屏模式」选择（默认 splash 显示英雄原画 + 无畏池），不再因 OBS ?obs=1 强行隐藏背景原画
    const upperMode = theme.bpUpperMode || 'splash';

    canvas.className = `broadcast-canvas bp-root upper-${upperMode}`;

    // 1. 顶部品牌栏 ([大号召唤师奖杯 + S16 | 自定义品牌名])
    const emblemHtml = WB.renderBrandEmblemHtml(theme);
    document.getElementById('topBrandEmblem').innerHTML = emblemHtml;
    document.getElementById('topBrandEmblem').style.display = emblemHtml ? 'inline-flex' : 'none';
    document.getElementById('topBrandMark').textContent = theme.brandMark ?? 'S16';
    document.getElementById('topBrandTitle').textContent = theme.brandTitle || '';
    document.getElementById('topBrandDivider').style.display =
      (emblemHtml || theme.brandMark) && theme.brandTitle ? 'block' : 'none';

    // 2. 教练栏与双方信息
    const blue = st.teams.blue;
    const red = st.teams.red;
    const showCoaches = theme.showCoaches !== false;
    document.getElementById('blueCoachRow').classList.toggle('hidden', !showCoaches || !blue.coach);
    document.getElementById('redCoachRow').classList.toggle('hidden', !showCoaches || !red.coach);
    document.getElementById('blueCoachVal').textContent = blue.coach || '';
    document.getElementById('redCoachVal').textContent = red.coach || '';

    // 3. 1:1 复刻图四中央纯黑对阵方盒
    const draft = st.draft || {};
    const isRedTurn = draft.activeSide === 'red';

    document.getElementById('hubBrandSlot').textContent = theme.brandTitle || '';
    const arrowEl = document.getElementById('hubTurnArrow');
    arrowEl.classList.toggle('point-left', isRedTurn);

    renderLogo('hubBlueLogo', blue);
    renderLogo('hubRedLogo', red);
    document.getElementById('hubCenterCup').innerHTML = emblemHtml || WB.SUMMONERS_CUP_SVG;

    document.getElementById('hubBlueTag').textContent = blue.tag;
    document.getElementById('hubRedTag').textContent = red.tag;
    document.getElementById('hubPatchTxt').textContent = st.tournament.patch || 'PATCH 26.20';

    // BO3 (2 格) / BO5 (3 格) 小局比分框实时同步 (BO1 隐藏)
    const fmt = String(st.tournament?.format || 'BO1').toUpperCase();
    const maxWins = fmt === 'BO5' ? 3 : fmt === 'BO3' ? 2 : 0;
    const hubSeriesRow = document.getElementById('hubSeriesRow');
    if (hubSeriesRow) {
      hubSeriesRow.classList.toggle('hidden', maxWins === 0);
      hubSeriesRow.classList.toggle('is-bo3', maxWins === 2);
      if (maxWins > 0) {
        const bWins = Math.max(0, Math.min(maxWins, Number(blue.score || 0)));
        const rWins = Math.max(0, Math.min(maxWins, Number(red.score || 0)));
        document.getElementById('hubBluePips').innerHTML = Array.from(
          { length: maxWins },
          (_, i) => `<span class="hub-bo-box ${i < bWins ? 'won-blue' : ''}"></span>`
        ).join('');
        document.getElementById('hubRedPips').innerHTML = Array.from(
          { length: maxWins },
          (_, i) => `<span class="hub-bo-box ${i < rWins ? 'won-red' : ''}"></span>`
        ).join('');
      }
    }

    // 同步 60fps 纯白烧绳子倒计时引擎
    syncFuseFromDraft(draft, Boolean(st.simulator && st.simulator.running));

    // 4. 更新 Ban & Pick 卡槽
    updateBans(blueBanViews, draft.blueBans, version);
    updateBans(redBanViews, draft.redBans, version);
    const activeBlue = updatePicks(bluePickViews, draft.bluePicks);
    const activeRed = updatePicks(redPickViews, draft.redPicks);

    // 5. 上半屏红蓝分路对齐全局无畏征召矩阵
    const showFearless = Boolean(st.tournament.fearlessEnabled && Array.isArray(st.fearlessGames) && st.fearlessGames.length > 0);
    document.getElementById('floatingFearlessBar').classList.toggle('hidden', !showFearless);

    const fHash = JSON.stringify(st.fearlessGames) + '@' + version + '@' + showFearless + '@' + blue.tag + '@' + red.tag;
    if (fHash !== lastFearlessHash) {
      lastFearlessHash = fHash;
      if (showFearless) {
        const matrixHtml = buildFearlessMatrixHtml(st.fearlessGames, version, blue.tag, red.tag);
        document.getElementById('floatingFearlessList').innerHTML = matrixHtml;
        document.getElementById('tbFearlessBody').innerHTML = matrixHtml;
      } else {
        document.getElementById('tbFearlessBody').innerHTML = '<div style="color:rgba(255,255,255,0.4);font-size:13px;">当前为常规征召模式 / 暂无前序小局记录</div>';
      }
    }

    // 6. 上半屏无边框主视觉焦点
    const activeBan = [...(draft.blueBans || []), ...(draft.redBans || [])].find((b) => b && b.active && b.championId);
    const focusSlot = activeBlue || activeRed || activeBan ||
      [...(draft.redPicks || []), ...(draft.bluePicks || [])].reverse().find((p) => p && p.championId);

    const splashImg = document.getElementById('upperSplashImg');
    const tbSpotImg = document.getElementById('tbSpotImg');
    const statusEl = document.getElementById('cfcStatus');
    const heroEl = document.getElementById('cfcHeroName');
    const subEl = document.getElementById('cfcSub');

    statusEl.classList.toggle('is-red', isRedTurn);

    if (focusSlot && focusSlot.championId) {
      if (lastUpperSplashChamp !== focusSlot.championId) {
        lastUpperSplashChamp = focusSlot.championId;
        const url = WB.champSplashUrl(focusSlot.championId);
        const seq = ++splashLoadSeq;
        splashImg.classList.add('is-switching');
        const preloader = new Image();
        preloader.onload = () => {
          if (seq !== splashLoadSeq) return;
          splashImg.src = url;
          splashImg.classList.remove('is-empty', 'is-switching');
          tbSpotImg.src = url;
        };
        preloader.onerror = () => {
          if (seq !== splashLoadSeq) return;
          splashImg.classList.remove('is-switching');
        };
        preloader.src = url;
      }
      const isBanFocus = focusSlot === activeBan;
      statusEl.textContent = isBanFocus
        ? `${isRedTurn ? red.tag : blue.tag} · BANNING`
        : focusSlot.active
          ? `${isRedTurn ? red.tag : blue.tag} · ${focusSlot.summonerName || ''} 正在选择`
          : `${blue.tag} VS ${red.tag} · ${st.tournament.title || ''}`;
      heroEl.textContent = focusSlot.championTitle
        ? `${focusSlot.championTitle} · ${focusSlot.championName}`
        : (focusSlot.championName || focusSlot.championId);
      subEl.textContent = focusSlot.summonerName
        ? `${focusSlot.summonerName} // ${focusSlot.role || ''}`
        : `${st.tournament.format} · GAME ${st.tournament.gameNumber}`;

      document.getElementById('tbSpotKicker').textContent = statusEl.textContent;
      document.getElementById('tbSpotTitle').textContent = heroEl.textContent;
    } else {
      lastUpperSplashChamp = '';
      splashImg.classList.add('is-empty');
      statusEl.textContent = st.tournament.title || 'BAN / PICK PHASE';
      heroEl.textContent = `${blue.tag}  VS  ${red.tag}`;
      subEl.textContent = `${st.tournament.format} · GAME ${st.tournament.gameNumber} · ${st.tournament.patch}`;
    }

    // 战术看板头部同步
    renderLogo('tbBlueCrest', blue);
    renderLogo('tbRedCrest', red);
    document.getElementById('tbBlueTag').textContent = blue.tag;
    document.getElementById('tbBlueFull').textContent = blue.name;
    document.getElementById('tbBlueScore').textContent = String(blue.score ?? 0);
    document.getElementById('tbRedTag').textContent = red.tag;
    document.getElementById('tbRedFull').textContent = red.name;
    document.getElementById('tbRedScore').textContent = String(red.score ?? 0);
    document.getElementById('tbStageTitle').textContent = st.tournament.title || '';
    document.getElementById('tbBoFormat').textContent = `GAME ${st.tournament.gameNumber} · ${st.tournament.format}`;
  }

  WB.connectStateStream(renderState);
})();
