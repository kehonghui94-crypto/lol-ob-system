(function () {
  const WB = window.WorldsBroadcast;
  const params = new URLSearchParams(window.location.search);
  const forceObsTransparent = params.get('obs') === '1';
  const isDesktopOverlay = params.get('overlay') === '1';

  const canvas = document.getElementById('obCanvas');
  WB.fitBroadcastCanvas(canvas, true);
  if (isDesktopOverlay) {
    canvas.classList.add('mode-overlay');
  }
  if (window.self !== window.top) {
    canvas.classList.add('in-iframe');
  }

  // 浏览器直采实时《英雄联盟》游戏/回放窗口 (无需 OBS 也能看实况底图)
  const liveVideoEl = document.getElementById('liveGameVideo');
  const btnCaptureGame = document.getElementById('btnCaptureGame');
  const btnStopCapture = document.getElementById('btnStopCapture');
  const btnObFullscreen = document.getElementById('btnObFullscreen');
  const captureBar = document.getElementById('browserCaptureBar');
  let activeCaptureStream = null;
  let blackCheckTimer = null;

  // 创建轻量黑屏自检提示条（仅当捕获到纯黑帧时浮现，有画面后自动消失）
  let capHintEl = null;
  if (captureBar) {
    capHintEl = document.createElement('span');
    capHintEl.className = 'cap-hint hidden';
    captureBar.prepend(capHintEl);
  }

  function clearBlackCheck() {
    if (blackCheckTimer) {
      clearInterval(blackCheckTimer);
      blackCheckTimer = null;
    }
    if (capHintEl) capHintEl.classList.add('hidden');
    canvas.classList.remove('capture-is-black');
  }

  function startBlackFrameCheck() {
    clearBlackCheck();
    const probe = document.createElement('canvas');
    probe.width = 16;
    probe.height = 9;
    const ctx = probe.getContext('2d', { willReadFrequently: true });

    blackCheckTimer = setInterval(() => {
      if (!activeCaptureStream || !liveVideoEl || liveVideoEl.readyState < 2 || liveVideoEl.videoWidth === 0) {
        return;
      }
      try {
        ctx.drawImage(liveVideoEl, 0, 0, 16, 9);
        const data = ctx.getImageData(0, 0, 16, 9).data;
        let maxLuma = 0;
        for (let i = 0; i < data.length; i += 4) {
          const lum = data[i] + data[i + 1] + data[i + 2];
          if (lum > maxLuma) maxLuma = lum;
        }
        if (maxLuma < 12) {
          canvas.classList.add('capture-is-black');
          if (capHintEl) {
            capHintEl.textContent = '检测到黑帧：请将游戏改为【无边框】且不要最小化';
            capHintEl.classList.remove('hidden');
          }
        } else {
          canvas.classList.remove('capture-is-black');
          if (capHintEl) capHintEl.classList.add('hidden');
        }
      } catch (_) {}
    }, 1200);
  }

  function stopLiveGameCapture() {
    clearBlackCheck();
    if (activeCaptureStream) {
      activeCaptureStream.getTracks().forEach((t) => t.stop());
      activeCaptureStream = null;
    }
    if (liveVideoEl) {
      liveVideoEl.srcObject = null;
      liveVideoEl.classList.add('hidden');
    }
    canvas.classList.remove('has-live-video');
    if (btnCaptureGame) btnCaptureGame.textContent = '📺 接入游戏画面';
    if (btnStopCapture) btnStopCapture.classList.add('hidden');
  }

  if (btnCaptureGame && navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
    btnCaptureGame.addEventListener('click', async () => {
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: 60 },
            cursor: 'never'
          },
          audio: false
        });
        stopLiveGameCapture();
        activeCaptureStream = stream;
        liveVideoEl.classList.remove('hidden');
        liveVideoEl.srcObject = stream;
        await liveVideoEl.play().catch(() => {});
        canvas.classList.add('has-live-video');
        btnCaptureGame.textContent = '🔄 切换游戏窗口';
        btnStopCapture.classList.remove('hidden');
        startBlackFrameCheck();
        const track = stream.getVideoTracks()[0];
        if (track) {
          track.addEventListener('ended', stopLiveGameCapture);
        }
      } catch (_) {
        // 用户取消选择窗口，保持当前状态
      }
    });
  }

  if (btnStopCapture) {
    btnStopCapture.addEventListener('click', stopLiveGameCapture);
  }

  if (btnObFullscreen) {
    btnObFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
  }

  const ROLES = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];

  // 注入顶部主计分牌官方与精绘图标
  document.getElementById('icoBlueTower').innerHTML = WB.OBJECTIVE_SVGS.tower;
  document.getElementById('icoRedTower').innerHTML = WB.OBJECTIVE_SVGS.tower;
  document.getElementById('icoBlueCoins').innerHTML = WB.OBJECTIVE_SVGS.coins;
  document.getElementById('icoRedCoins').innerHTML = WB.OBJECTIVE_SVGS.coins;
  document.getElementById('icoBlueFeats').innerHTML = WB.OBJECTIVE_SVGS.feats;
  document.getElementById('icoRedFeats').innerHTML = WB.OBJECTIVE_SVGS.feats;

  // 创建顶部 5 路大招水晶环 (含 2026 分路任务鎏金角标)
  function createUltRoleCircles(containerId) {
    const wrap = document.getElementById(containerId);
    wrap.innerHTML = '';
    return ROLES.map((role) => {
      const el = document.createElement('span');
      el.className = 'ult-role-circle';
      el.title = `${role} 大招与分路任务状态`;
      el.innerHTML = `${WB.roleSvg(role, true)}<span class="role-quest-pip"></span>`;
      wrap.appendChild(el);
      return el;
    });
  }

  const blueUltCircles = createUltRoleCircles('obBlueUltRoles');
  const redUltCircles = createUltRoleCircles('obRedUltRoles');

  // 创建底部悬浮水晶 5v5 数据行
  const container = document.getElementById('dockRowsContainer');
  const rowViews = ROLES.map((role) => {
    const row = document.createElement('div');
    row.className = 'sb-row';

    const sixItemsHtml = Array.from(
      { length: 6 },
      (_, i) => `<div class="item-cell" data-slot="${i}"><img alt="" /><span class="item-stack tabular"></span></div>`
    ).join('');

    const sixSlotsHtml = `
      <div class="items-layer">${sixItemsHtml}</div>
      <div class="runes-layer"></div>
    `;

    const roleQuestHtml = `
      <div class="col-role-quest" title="${role} 分路任务">
        <img class="rq-img" alt="" />
        <span class="rq-placeholder">${WB.roleSvg(role, true)}</span>
        <span class="rq-tag"></span>
        <span class="rq-count tabular"></span>
        <div class="rq-prog-track"><div class="rq-prog-fill"></div></div>
      </div>
    `;

    row.innerHTML = `
      <div class="sb-player-half blue-half">
        <div class="col-vision-trinket">
          <span class="vision-num tabular">0</span>
          <div class="trinket-slot"><img class="tr-img" alt="" /></div>
        </div>
        <div class="col-items-six">${sixSlotsHtml}</div>
        ${roleQuestHtml}
        <div class="col-spells-two">
          <img class="sp1" alt="" />
          <img class="sp2" alt="" />
        </div>
        <div class="col-portrait">
          <img class="av-img" alt="" />
          <span class="portrait-ult"></span>
          <span class="portrait-keystone"><img class="ks-img" alt="" /></span>
          <span class="portrait-lvl tabular">1</span>
          <div class="portrait-quest-track"><div class="portrait-quest-fill"></div></div>
          <div class="portrait-dead-mask tabular">0</div>
        </div>
        <div class="col-telemetry">
          <div class="tele-top-line">
            <span class="tele-ign">Player</span>
            <span class="tele-cs tabular">0</span>
          </div>
          <div class="tele-bot-line">
            <div class="tele-bars">
              <div class="bar-hp"><div class="bar-hp-fill" style="width:100%"></div></div>
              <div class="bar-mp"><div class="bar-mp-fill" style="width:80%"></div></div>
            </div>
            <span class="tele-kda tabular">0/0/0</span>
          </div>
        </div>
      </div>

      <div class="col-center-diff tabular">-</div>

      <div class="sb-player-half red-half">
        <div class="col-telemetry">
          <div class="tele-top-line">
            <span class="tele-cs tabular">0</span>
            <span class="tele-ign">Player</span>
          </div>
          <div class="tele-bot-line">
            <span class="tele-kda tabular">0/0/0</span>
            <div class="tele-bars">
              <div class="bar-hp"><div class="bar-hp-fill" style="width:100%"></div></div>
              <div class="bar-mp"><div class="bar-mp-fill" style="width:80%"></div></div>
            </div>
          </div>
        </div>
        <div class="col-portrait">
          <img class="av-img" alt="" />
          <span class="portrait-ult"></span>
          <span class="portrait-keystone"><img class="ks-img" alt="" /></span>
          <span class="portrait-lvl tabular">1</span>
          <div class="portrait-quest-track"><div class="portrait-quest-fill"></div></div>
          <div class="portrait-dead-mask tabular">0</div>
        </div>
        <div class="col-spells-two">
          <img class="sp1" alt="" />
          <img class="sp2" alt="" />
        </div>
        ${roleQuestHtml}
        <div class="col-items-six">${sixSlotsHtml}</div>
        <div class="col-vision-trinket">
          <span class="vision-num tabular">0</span>
          <div class="trinket-slot"><img class="tr-img" alt="" /></div>
        </div>
      </div>
    `;

    container.appendChild(row);

    const bindHalf = (sel) => {
      const half = row.querySelector(sel);
      return {
        half,
        vision: half.querySelector('.vision-num'),
        trImg: half.querySelector('.tr-img'),
        runesLayer: half.querySelector('.runes-layer'),
        rqBox: half.querySelector('.col-role-quest'),
        rqImg: half.querySelector('.rq-img'),
        rqPlaceholder: half.querySelector('.rq-placeholder'),
        rqTag: half.querySelector('.rq-tag'),
        rqCount: half.querySelector('.rq-count'),
        rqProgFill: half.querySelector('.rq-prog-fill'),
        itemCells: Array.from(half.querySelectorAll('.item-cell')),
        itemImgs: Array.from(half.querySelectorAll('.item-cell img')),
        itemStacks: Array.from(half.querySelectorAll('.item-cell .item-stack')),
        sp1: half.querySelector('.sp1'),
        sp2: half.querySelector('.sp2'),
        portraitBox: half.querySelector('.col-portrait'),
        questFill: half.querySelector('.portrait-quest-fill'),
        av: half.querySelector('.av-img'),
        ksImg: half.querySelector('.ks-img'),
        ult: half.querySelector('.portrait-ult'),
        lvl: half.querySelector('.portrait-lvl'),
        deadMask: half.querySelector('.portrait-dead-mask'),
        ign: half.querySelector('.tele-ign'),
        cs: half.querySelector('.tele-cs'),
        kda: half.querySelector('.tele-kda'),
        hp: half.querySelector('.bar-hp-fill'),
        mp: half.querySelector('.bar-mp-fill'),
        cache: {}
      };
    };

    return {
      role,
      blue: bindHalf('.blue-half'),
      red: bindHalf('.red-half'),
      diffCell: row.querySelector('.col-center-diff')
    };
  });

  const VOID_LABELS = {
    voidgrubs: 'VOIDGRUBS',
    herald: 'RIFT HERALD',
    baron: 'BARON NASHOR'
  };

  const DRAGON_GLEAM_COLORS = {
    infernal: '#f06b34',
    ocean: '#59e0c6',
    cloud: '#b5d6ec',
    hextech: '#5cd8ef',
    chemtech: '#9ae042',
    mountain: '#e0a756',
    elder: '#f5d98a'
  };

  let lastVoidKind = '';
  let lastNextDrake = '';

  function renderTeamLogo(elId, team) {
    const el = document.getElementById(elId);
    if (team.logoUrl) {
      el.classList.add('has-img');
      el.innerHTML = `<img src="${team.logoUrl}" alt="${team.tag}" />`;
    } else {
      el.classList.remove('has-img');
      el.textContent = team.logoText || team.tag;
    }
  }

  function updateHalf(view, p, version, reverseItemsForBlue, side, roleIdx, flashMap) {
    if (!p) return;
    view.half.classList.toggle('is-dead', Boolean(p.isDead));
    view.ign.textContent = p.summonerName || '';
    view.cs.textContent = String(p.cs || 0);
    view.kda.textContent = `${p.kills || 0}/${p.deaths || 0}/${p.assists || 0}`;
    view.vision.textContent = String(p.wardScore ?? 0);
    view.lvl.textContent = String(p.level || 1);
    view.ult.classList.toggle('ready', Boolean(p.ultReady));
    view.hp.style.width = `${p.isDead ? 0 : Math.max(0, Math.min(100, Number(p.hpPercent ?? 100)))}%`;
    view.mp.style.width = `${p.isDead ? 0 : Math.max(0, Math.min(100, Number(p.mpPercent ?? 80)))}%`;

    // 头像角标实时基石符文
    const ksIcon = p.runes?.keystone?.icon || '';
    if (view.ksImg) {
      if (view.cache.ks !== ksIcon) {
        view.cache.ks = ksIcon;
        if (ksIcon) {
          view.ksImg.src = WB.runeIconUrl(ksIcon);
          view.ksImg.parentElement.style.display = 'flex';
        } else {
          view.ksImg.parentElement.style.display = 'none';
        }
      }
    }

    // 底部 6 格原位符文层渲染 (优先 6 枚完整天赋图标 1:1 填满 6 格；若 2999 仅返回基石+主副系则渲染等宽紧凑符文条)
    if (view.runesLayer && p.runes) {
      const six = Array.isArray(p.runes.allSix) ? p.runes.allSix.filter((r) => r && r.icon) : [];
      const ks = p.runes.keystone || {};
      const pri = p.runes.primaryTree || {};
      const sub = p.runes.secondaryTree || {};
      const rKey = six.length >= 6
        ? `six:${six.map((r) => r.id).join(',')}`
        : `cmp:${ks.id || ''}:${pri.id || ''}:${sub.id || ''}:${ks.name || ''}`;
      if (view.cache.runesLayer !== rKey) {
        view.cache.runesLayer = rKey;
        if (six.length >= 6) {
          view.runesLayer.innerHTML = six
            .slice(0, 6)
            .map((r, idx) => {
              const cls = idx === 0 ? 'is-keystone' : idx >= 4 ? 'is-secondary' : '';
              return `<div class="rune-cell ${cls}" title="${r.name || ''}"><img src="${WB.runeIconUrl(r.icon)}" alt="${r.name || ''}" /></div>`;
            })
            .join('');
        } else {
          view.runesLayer.innerHTML = `
            <div class="rune-compact-strip">
              <span class="rcs-ks-box">${ks.icon ? `<img src="${WB.runeIconUrl(ks.icon)}" alt="${ks.name || ''}" />` : ''}</span>
              <span class="rcs-tree-pair">
                ${pri.icon ? `<img src="${WB.runeIconUrl(pri.icon)}" alt="${pri.name || ''}" />` : ''}
                ${sub.icon ? `<img src="${WB.runeIconUrl(sub.icon)}" alt="${sub.name || ''}" />` : ''}
              </span>
              <div class="rcs-text">
                <span class="rcs-ks-name">${ks.name || '基石符文'}</span>
                <span class="rcs-tree-name">${pri.name || ''}${sub.name ? ` · ${sub.name}` : ''}</span>
              </div>
            </div>
          `;
        }
      }
    }

    // 2026 分路任务进度光条 + 专属第 7 分路任务奖励槽 (TOP强化TP / JGL打野蛋→1200 / MID三级鞋 / BOT专属鞋槽 / SUP控制守卫折扣槽)
    const rq = p.roleQuest || null;
    const questDone = Boolean(rq ? rq.done : p.questDone);
    const qPct = questDone ? 100 : Math.max(0, Math.min(100, Number(rq ? rq.progress : (p.questProgress || 0))));
    view.portraitBox.classList.toggle('quest-done', questDone);
    view.questFill.style.width = `${qPct}%`;

    if (view.rqBox) {
      view.rqBox.classList.toggle('is-done', questDone);
      view.rqProgFill.style.width = `${qPct}%`;
      const rewardType = rq?.rewardType || 'none';
      const rewardId = rq?.rewardId || '';
      const rewardCount = Number(rq?.rewardCount || 0);
      const rqKind = rq?.kind || ROLES[roleIdx]?.toLowerCase() || '';
      view.rqBox.title = rq?.label ? `${ROLES[roleIdx]} ${rq.label} (${qPct}%)` : `${ROLES[roleIdx]} 分路任务`;

      const rqKey = `${rewardType}:${rewardId}:${questDone}@${version}`;
      if (view.cache.rq !== rqKey) {
        view.cache.rq = rqKey;
        if (rewardType === 'spell' && rewardId) {
          view.rqImg.src = WB.spellIconUrl(rewardId, version);
          view.rqImg.style.display = 'block';
          view.rqPlaceholder.style.display = 'none';
        } else if (rewardType === 'item' && Number(rewardId) > 0) {
          view.rqImg.src = WB.itemIconUrl(Number(rewardId), version);
          view.rqImg.style.display = 'block';
          view.rqPlaceholder.style.display = 'none';
        } else {
          view.rqImg.removeAttribute('src');
          view.rqImg.style.display = 'none';
          view.rqPlaceholder.style.display = 'flex';
        }
      }

      if (rewardCount > 0) {
        view.rqCount.textContent = String(rewardCount);
        view.rqCount.classList.add('show');
      } else {
        view.rqCount.classList.remove('show');
      }

      let microTag = '';
      if (questDone) {
        if (rqKind === 'top') microTag = 'TP+';
        else if (rqKind === 'jgl') microTag = '1200';
        else if (rqKind === 'mid') microTag = 'T3';
      }
      if (microTag) {
        view.rqTag.textContent = microTag;
        view.rqTag.classList.add('show');
      } else {
        view.rqTag.classList.remove('show');
      }
    }

    if (p.isDead) {
      const rt = Math.max(0, Math.ceil(Number(p.respawnTimer || 0)));
      view.deadMask.textContent = rt > 0 ? String(rt) : '1';
    }

    const avKey = `${p.championId}@${version}`;
    if (view.cache.av !== avKey) {
      view.cache.av = avKey;
      view.av.src = p.championId ? WB.champSquareUrl(p.championId, version) : '';
    }

    const spells = Array.isArray(p.spells) && p.spells.length >= 2
      ? p.spells
      : ['SummonerFlash', 'SummonerTeleport'];
    const spKey = `${spells.join(',')}@${version}`;
    if (view.cache.sp !== spKey) {
      view.cache.sp = spKey;
      view.sp1.src = WB.spellIconUrl(spells[0], version);
      view.sp2.src = WB.spellIconUrl(spells[1], version);
    }

    const rawItems = Array.isArray(p.items) ? p.items.slice(0, 6) : [];
    const rawCounts = Array.isArray(p.itemCounts) ? p.itemCounts.slice(0, 6) : [];
    const paired = [];
    for (let i = 0; i < 6; i++) {
      paired.push({ id: Number(rawItems[i] || 0), count: Number(rawCounts[i] || 1) });
    }
    const filled = paired.filter((x) => x.id > 0);
    const empties = paired.filter((x) => x.id <= 0);
    const ordered = reverseItemsForBlue ? [...empties, ...filled] : [...filled, ...empties];

    const nowTs = Date.now();
    for (let i = 0; i < 6; i++) {
      const { id, count } = ordered[i];
      const ikey = `${id}:${count}@${version}`;
      if (view.cache[`it${i}`] !== ikey) {
        view.cache[`it${i}`] = ikey;
        const img = view.itemImgs[i];
        const stackEl = view.itemStacks[i];
        if (id > 0) {
          img.src = WB.itemIconUrl(id, version);
          img.style.display = 'block';
          if (count > 1) {
            stackEl.textContent = String(count);
            stackEl.classList.add('show');
          } else {
            stackEl.classList.remove('show');
          }
        } else {
          img.removeAttribute('src');
          img.style.display = 'none';
          stackEl.classList.remove('show');
        }
      }
      if (view.itemCells && view.itemCells[i]) {
        const flashExp = id > 0 && flashMap ? Number(flashMap[`${side}:${roleIdx}:${id}`] || 0) : 0;
        view.itemCells[i].classList.toggle('just-bought', flashExp > nowTs);
      }
    }

    const trId = Number(p.trinket || 0);
    const trKey = `${trId}@${version}`;
    if (view.cache.tr !== trKey) {
      view.cache.tr = trKey;
      if (trId > 0) {
        view.trImg.src = WB.itemIconUrl(trId, version);
        view.trImg.style.display = 'block';
      } else {
        view.trImg.removeAttribute('src');
        view.trImg.style.display = 'none';
      }
    }
  }

  function renderBoDots(id, format, score, wonClass) {
    const el = document.getElementById(id);
    if (!el) return;
    const fmt = String(format || 'BO1').toUpperCase();
    const maxWins = fmt === 'BO5' ? 3 : fmt === 'BO3' ? 2 : 0;
    el.classList.toggle('hidden', maxWins === 0);
    el.classList.toggle('is-bo3', maxWins === 2);
    if (maxWins === 0) {
      el.innerHTML = '';
      return;
    }
    const clamped = Math.max(0, Math.min(maxWins, Number(score || 0)));
    let html = '';
    for (let i = 0; i < maxWins; i++) {
      html += `<span class="sb-bo-dot ${i < clamped ? wonClass : ''}"></span>`;
    }
    el.innerHTML = html;
  }

  function renderEarnedDragons(id, list) {
    const arr = Array.isArray(list) ? list : [];
    document.getElementById(id).innerHTML = arr
      .map((dtype) => {
        const info = WB.getDragonInfo(dtype);
        return `<span class="earned-drake-ico" title="${info.name}"><img src="${info.img}" alt="${info.name}" /></span>`;
      })
      .join('');
  }

  function renderGoldGraph(history, blueTag, redTag, currentDiff, theme) {
    const svg = document.getElementById('goldTrendSvg');
    const pts = Array.isArray(history) && history.length >= 2 ? [...history, currentDiff] : [0, currentDiff];
    const maxAbs = Math.max(1500, ...pts.map((v) => Math.abs(v)));
    const w = 420;
    const h = 88;
    const midY = h / 2;

    const coords = pts.map((v, idx) => {
      const x = (idx / (pts.length - 1)) * w;
      const y = midY - (v / maxAbs) * (midY - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const linePath = `M ${coords.join(' L ')}`;
    const areaPath = `${linePath} L ${w},${midY} L 0,${midY} Z`;
    const color = currentDiff >= 0 ? (theme.blueColor || '#2fa8ff') : (theme.redColor || '#f0384e');

    svg.innerHTML = `
      <line x1="0" y1="${midY}" x2="${w}" y2="${midY}" stroke="rgba(255,255,255,0.16)" stroke-dasharray="3 3" />
      <path d="${areaPath}" fill="${color}" fill-opacity="0.22" />
      <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.4" />
    `;
    const leadEl = document.getElementById('ggCurrentLead');
    leadEl.textContent = Math.abs(currentDiff) < 100
      ? 'EVEN'
      : `${currentDiff > 0 ? blueTag : redTag} +${WB.formatDiffShort(currentDiff)}`;
    leadEl.style.color = color;
  }

  function renderDamageDrawer(bluePlayers, redPlayers, blueTag, redTag, version) {
    document.getElementById('dcdBlueTag').textContent = blueTag;
    document.getElementById('dcdRedTag').textContent = redTag;
    const all = [...(bluePlayers || []), ...(redPlayers || [])];
    const maxDmg = Math.max(1000, ...all.map((p) => Number(p?.damageToChamps || 0)));
    const fmtDmg = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}K` : String(v));

    let html = '';
    for (let i = 0; i < 5; i++) {
      const bp = bluePlayers[i] || {};
      const rp = redPlayers[i] || {};
      const bd = Number(bp.damageToChamps || 0);
      const rd = Number(rp.damageToChamps || 0);
      const bPct = Math.round((bd / maxDmg) * 100);
      const rPct = Math.round((rd / maxDmg) * 100);

      html += `
        <div class="dcd-row">
          <div class="dcd-side blue-dmg">
            <img class="dcd-av" src="${bp.championId ? WB.champSquareUrl(bp.championId, version) : ''}" alt="" />
            <div class="dcd-bar-wrap">
              <div class="dcd-meta"><span>${bp.summonerName || ''}</span><span class="tabular">${fmtDmg(bd)}</span></div>
              <div class="dcd-track"><div class="dcd-fill" style="width:${bPct}%"></div></div>
            </div>
          </div>
          <div class="dcd-mid-sep">${ROLES[i]}</div>
          <div class="dcd-side red-dmg">
            <img class="dcd-av" src="${rp.championId ? WB.champSquareUrl(rp.championId, version) : ''}" alt="" />
            <div class="dcd-bar-wrap">
              <div class="dcd-meta"><span>${rp.summonerName || ''}</span><span class="tabular">${fmtDmg(rd)}</span></div>
              <div class="dcd-track"><div class="dcd-fill" style="width:${rPct}%"></div></div>
            </div>
          </div>
        </div>
      `;
    }
    document.getElementById('damageRowsBox').innerHTML = html;
  }

  const MULTIKILL_LABELS = {
    2: '双杀 · DOUBLE',
    3: '三杀 · TRIPLE',
    4: '四杀 · QUADRA',
    5: '五杀 · PENTA'
  };

  let lastStateRef = null;
  let lastFeedSignature = '';
  let lastItemAlertSignature = '';
  let lastObjRibbonId = '';
  let lastRunesInDock = null;
  let morphClearTimer = null;
  const lastStatValues = {};

  function setStatWithPulse(elId, val) {
    const el = document.getElementById(elId);
    if (!el) return;
    const str = String(val ?? 0);
    if (lastStatValues[elId] !== undefined && lastStatValues[elId] !== str) {
      el.classList.remove('stat-just-changed');
      void el.offsetWidth;
      el.classList.add('stat-just-changed');
    }
    lastStatValues[elId] = str;
    el.textContent = str;
  }

  function renderObjectiveRibbon(banner, blueTag, redTag, version, enabled) {
    const el = document.getElementById('objectiveRibbon');
    if (!el) return;
    if (!enabled || !banner || (banner.expiresAt && banner.expiresAt <= Date.now())) {
      el.classList.add('hidden');
      lastObjRibbonId = '';
      return;
    }
    const sig = `${banner.id}:${banner.stolen}`;
    if (sig === lastObjRibbonId) return;
    lastObjRibbonId = sig;

    el.classList.remove('hidden', 'side-blue', 'side-red');
    el.classList.add(banner.side === 'red' ? 'side-red' : 'side-blue');

    const info = banner.objCategory === 'dragon'
      ? WB.getDragonInfo(banner.objType)
      : WB.getVoidMonsterInfo(banner.objType);
    document.getElementById('norIconBox').innerHTML = `<img src="${info.img}" alt="${info.name}" />`;
    document.getElementById('norTeamTag').textContent = banner.side === 'red' ? redTag : blueTag;

    const avEl = document.getElementById('norKillerAv');
    if (banner.killerChamp) {
      avEl.src = WB.champSquareUrl(banner.killerChamp, version);
      avEl.style.display = 'block';
    } else {
      avEl.style.display = 'none';
    }
    document.getElementById('norKillerName').textContent = banner.killerName || '';
    document.getElementById('norVerb').textContent = banner.stolen ? '抢下' : '击杀';
    document.getElementById('norTargetName').textContent = banner.countNow ? `${info.name} (#${banner.countNow})` : info.name;
    document.getElementById('norStealBadge').classList.toggle('hidden', !banner.stolen);
  }

  function renderLiveFeed(feedList, version, enabled) {
    const box = document.getElementById('liveEventFeed');
    if (!box) return;
    const nowTs = Date.now();
    const active = enabled && Array.isArray(feedList)
      ? feedList.filter((f) => !f.expiresAt || f.expiresAt > nowTs).slice(0, 4)
      : [];
    const sig = active.map((f) => `${f.id}:${f.isFirstBlood}:${f.multikill}`).join('|');
    if (sig === lastFeedSignature) return;
    lastFeedSignature = sig;

    if (!active.length) {
      box.innerHTML = '';
      return;
    }

    box.innerHTML = active
      .map((ev) => {
        const sideCls = ev.side === 'red' ? 'side-red' : 'side-blue';
        if (ev.kind === 'kill') {
          const isHi = ev.isFirstBlood || ev.multikill >= 2;
          const badgeHtml = ev.multikill >= 2
            ? `<span class="fb-badge gold">${MULTIKILL_LABELS[ev.multikill] || `${ev.multikill}杀`}</span>`
            : ev.isFirstBlood
              ? '<span class="fb-badge gold">一血 · FB</span>'
              : '<span class="fb-sword">⚔</span>';
          const assistsHtml = Array.isArray(ev.assisters) && ev.assisters.length
            ? `<span class="fb-assists">${ev.assisters.map((a) => `<img src="${WB.champSquareUrl(a.champ, version)}" alt="" />`).join('')}</span>`
            : '';
          return `
            <div class="feed-blade ${sideCls} ${isHi ? 'is-highlight' : ''}">
              ${ev.killerChamp ? `<img class="fb-av" src="${WB.champSquareUrl(ev.killerChamp, version)}" alt="" />` : ''}
              <span class="fb-name">${ev.killerName || ''}</span>
              ${assistsHtml}
              ${badgeHtml}
              <span class="fb-name victim-name">${ev.victimName || ''}</span>
              ${ev.victimChamp ? `<img class="fb-av victim" src="${WB.champSquareUrl(ev.victimChamp, version)}" alt="" />` : ''}
            </div>
          `;
        }
        if (ev.kind === 'objective') {
          const info = ev.objCategory === 'dragon'
            ? WB.getDragonInfo(ev.objType)
            : WB.getVoidMonsterInfo(ev.objType);
          return `
            <div class="feed-blade ${sideCls} is-highlight">
              ${ev.killerChamp ? `<img class="fb-av" src="${WB.champSquareUrl(ev.killerChamp, version)}" alt="" />` : ''}
              <span class="fb-name">${ev.killerName || ''}</span>
              <span class="fb-badge gold">${ev.stolen ? '抢下' : '击杀'} ${info.name}</span>
              <img class="fb-obj-ico" src="${info.img}" alt="${info.name}" />
            </div>
          `;
        }
        if (ev.kind === 'turret' || ev.kind === 'inhib') {
          return `
            <div class="feed-blade ${sideCls}">
              ${ev.killerChamp ? `<img class="fb-av" src="${WB.champSquareUrl(ev.killerChamp, version)}" alt="" />` : ''}
              <span class="fb-name">${ev.killerName || ''}</span>
              <span class="fb-badge">${ev.label || '推塔'}</span>
              <img class="fb-obj-ico" src="/assets/icons/tower.png" alt="Tower" />
            </div>
          `;
        }
        if (ev.kind === 'ace') {
          return `
            <div class="feed-blade ${sideCls} is-highlight">
              <span class="fb-badge gold">${ev.title || '团灭 · ACE'}</span>
            </div>
          `;
        }
        return '';
      })
      .join('');
  }

  function renderItemAlerts(alerts, version, enabled) {
    const box = document.getElementById('itemAlertStack');
    if (!box) return;
    const nowTs = Date.now();
    const active = enabled && Array.isArray(alerts)
      ? alerts.filter((a) => !a.expiresAt || a.expiresAt > nowTs).slice(0, 3)
      : [];
    const sig = active.map((a) => a.id).join('|');
    if (sig === lastItemAlertSignature) return;
    lastItemAlertSignature = sig;

    if (!active.length) {
      box.innerHTML = '';
      return;
    }

    box.innerHTML = active
      .map((a) => {
        const sideCls = a.side === 'red' ? 'side-red' : 'side-blue';
        return `
          <div class="item-alert-card ${sideCls}">
            <img class="iac-champ" src="${WB.champSquareUrl(a.championId, version)}" alt="" />
            <div class="iac-meta">
              <div class="iac-top">
                <span class="iac-player">${a.summonerName || ''}</span>
                <span class="iac-tag">成装完成</span>
              </div>
              <span class="iac-item-name">${a.itemName || ''}</span>
            </div>
            <div class="iac-item-box">
              <img src="${WB.itemIconUrl(a.itemId, version)}" alt="${a.itemName || ''}" />
            </div>
          </div>
        `;
      })
      .join('');
  }

  function syncDockRunesTransition(shouldShow, gameTime, runesMode) {
    const dock = document.getElementById('obBottomDock');
    const badge = document.getElementById('deckRuneBadge');
    if (!dock) return;

    if (badge) {
      if (runesMode === 'auto' && shouldShow) {
        const remain = Math.max(0, 55 - Math.floor(gameTime));
        badge.textContent = `RUNES · 选手符文 (${remain}S 后切回装备)`;
      } else {
        badge.textContent = 'RUNES · 选手符文展示';
      }
    }

    if (lastRunesInDock !== null && lastRunesInDock !== shouldShow) {
      dock.classList.remove('is-morphing');
      void dock.offsetWidth;
      dock.classList.add('is-morphing');
      clearTimeout(morphClearTimer);
      morphClearTimer = setTimeout(() => dock.classList.remove('is-morphing'), 950);
    }
    lastRunesInDock = shouldShow;
    dock.classList.toggle('show-runes-in-dock', shouldShow);
  }

  // 每秒自动清理已过期的播报卡片，即使画面暂停或无新 SSE 推送也能按时淡出
  setInterval(() => {
    if (!lastStateRef || !lastStateRef.ingame) return;
    const st = lastStateRef;
    const opts = st.obOptions || {};
    const ver = st.ddragonVersion || '16.23.1';
    renderObjectiveRibbon(st.ingame.objectiveBanner, st.teams.blue.tag, st.teams.red.tag, ver, opts.showLiveFeed !== false);
    renderLiveFeed(st.ingame.liveFeed, ver, opts.showLiveFeed !== false);
    renderItemAlerts(st.ingame.itemAlerts, ver, opts.showItemAlerts !== false);
  }, 900);

  function renderState(st) {
    lastStateRef = st;
    if (!st || !st.ingame) return;
    const version = st.ddragonVersion || '16.23.1';
    const theme = st.theme || {};
    const opts = st.obOptions || {};
    const transparent = forceObsTransparent || st.obsTransparent;
    const isAramMode = st.ingame.gameMode === 'ARAM' || st.ingame.gameMode === 'KIWI';

    canvas.classList.toggle('mode-transparent', transparent);
    canvas.classList.toggle('mode-aram', isAramMode);

    document.getElementById('topScorebugWrap').classList.toggle('hidden', opts.showTopScorebug === false);
    document.getElementById('topleftTimers').classList.add('hidden');
    document.getElementById('obBottomDock').classList.toggle('hidden', opts.showBottomDock === false);
    document.getElementById('goldGraphDrawer').classList.toggle('hidden', !opts.showGoldGraph);
    document.getElementById('cornerStageStrip').classList.toggle('hidden', !opts.showCornerStageTag);

    const blue = st.teams.blue;
    const red = st.teams.red;
    const ig = st.ingame;
    const gameTime = Number(ig.gameTime || 0);

    // 1. 左上角黑曜切角野区刃片 (2026 S16 时间轴：8:00 巢虫 -> 14:45 消失 -> 15:00 先锋 -> 20:00 大龙)
    const voidKind = ig.voidMonsterOverride
      || (gameTime < 885 ? 'voidgrubs' : gameTime < 1200 ? 'herald' : 'baron');
    if (voidKind !== lastVoidKind) {
      lastVoidKind = voidKind;
      const vInfo = WB.getVoidMonsterInfo(voidKind);
      const vBox = document.getElementById('tlVoidIco');
      vBox.innerHTML = `<img src="${vInfo.img}" alt="${vInfo.name}" />`;
      vBox.style.background = vInfo.bg;
      document.getElementById('tlVoidLabel').textContent = VOID_LABELS[voidKind] || 'OBJECTIVE';
    }
    const rawVoidTimer = String(ig.baronTimer ?? 'LIVE').trim();
    const voidSpawned = !rawVoidTimer || rawVoidTimer === 'ALIVE' || rawVoidTimer === 'LIVE' || rawVoidTimer === '0:00' || rawVoidTimer === '00:00';
    document.querySelector('.void-pill').classList.toggle('is-spawned', voidSpawned);
    document.getElementById('tlVoidVal').textContent = rawVoidTimer;

    const nextDrake = ig.nextDragonType || ig.riftElement || 'infernal';
    const soulPointTarget = Math.max(1, (Number(ig.soulThreshold) || 4) - 1);
    const isSoulPoint =
      nextDrake !== 'elder' &&
      ((ig.blueStats.dragons?.length === soulPointTarget) || (ig.redStats.dragons?.length === soulPointTarget));
    if (nextDrake !== lastNextDrake) {
      lastNextDrake = nextDrake;
      const dInfo = WB.getDragonInfo(nextDrake);
      const dBox = document.getElementById('tlDragonIco');
      dBox.innerHTML = dInfo.img
        ? `<img src="${dInfo.img}" alt="${dInfo.name}" />`
        : (dInfo.svg || '');
      dBox.style.background = dInfo.bg;
    }
    document.getElementById('tlDragonLabel').textContent = isSoulPoint ? 'SOUL POINT' : nextDrake.toUpperCase();
    document.getElementById('dragonObjCard').classList.toggle('is-soul-point', isSoulPoint);

    const rawDrakeTimer = String(ig.dragonTimer ?? 'LIVE').trim();
    const drakeSpawned = !rawDrakeTimer || rawDrakeTimer === 'ALIVE' || rawDrakeTimer === 'LIVE' || rawDrakeTimer === '0:00' || rawDrakeTimer === '00:00';
    document.querySelector('.dragon-pill').classList.toggle('is-spawned', drakeSpawned);
    document.getElementById('tlDragonVal').textContent = rawDrakeTimer;

    // 2. 顶部大号召唤师徽章
    const emblemHtml = WB.renderBrandEmblemHtml(theme) || WB.SUMMONERS_CUP_SVG;
    document.getElementById('obCenterCup').innerHTML = emblemHtml;
    document.getElementById('csBrandBox').innerHTML = emblemHtml;
    document.getElementById('csBrandMark').textContent = theme.brandMark ?? 'S16';
    document.getElementById('csStageTxt').textContent = st.tournament.title || '';

    // 3. 顶部双层水晶计分牌
    document.getElementById('obBlueTag').textContent = blue.tag;
    document.getElementById('obBlueRegion').textContent = blue.region || '';
    renderTeamLogo('obBlueLogo', blue);
    renderBoDots('obBlueDots', st.tournament.format, blue.score, 'won-blue');

    document.getElementById('obRedTag').textContent = red.tag;
    document.getElementById('obRedRegion').textContent = red.region || '';
    renderTeamLogo('obRedLogo', red);
    renderBoDots('obRedDots', st.tournament.format, red.score, 'won-red');

    setStatWithPulse('obBlueTowers', ig.blueStats.towers || 0);
    setStatWithPulse('obRedTowers', ig.redStats.towers || 0);
    document.getElementById('obBlueGold').textContent = WB.formatGoldK(ig.blueStats.gold);
    document.getElementById('obRedGold').textContent = WB.formatGoldK(ig.redStats.gold);
    setStatWithPulse('obBlueKills', ig.blueStats.kills || 0);
    setStatWithPulse('obRedKills', ig.redStats.kills || 0);

    const totalDiff = Number(ig.blueStats.gold || 0) - Number(ig.redStats.gold || 0);
    const bBadge = document.getElementById('obBlueLeadBadge');
    const rBadge = document.getElementById('obRedLeadBadge');
    const bStack = bBadge.parentElement;
    const rStack = rBadge.parentElement;

    if (totalDiff >= 100) {
      bBadge.textContent = `+${WB.formatDiffShort(totalDiff)}`;
      bBadge.classList.remove('hidden');
      rBadge.classList.add('hidden');
      bStack.classList.add('has-lead');
      rStack.classList.remove('has-lead');
    } else if (totalDiff <= -100) {
      rBadge.textContent = `+${WB.formatDiffShort(totalDiff)}`;
      rBadge.classList.remove('hidden');
      bBadge.classList.add('hidden');
      rStack.classList.add('has-lead');
      bStack.classList.remove('has-lead');
    } else {
      bBadge.classList.add('hidden');
      rBadge.classList.add('hidden');
      bStack.classList.remove('has-lead');
      rStack.classList.remove('has-lead');
    }

    // 4. 下层 5 路大招晶环 + 2026 分路任务鎏金标识
    for (let i = 0; i < 5; i++) {
      const bp = ig.bluePlayers[i];
      const rp = ig.redPlayers[i];
      blueUltCircles[i].classList.toggle('is-ready', Boolean(bp && bp.ultReady));
      blueUltCircles[i].classList.toggle('is-dead', Boolean(bp && bp.isDead));
      blueUltCircles[i].classList.toggle('quest-done', Boolean(bp && bp.questDone));

      redUltCircles[i].classList.toggle('is-ready', Boolean(rp && rp.ultReady));
      redUltCircles[i].classList.toggle('is-dead', Boolean(rp && rp.isDead));
      redUltCircles[i].classList.toggle('quest-done', Boolean(rp && rp.questDone));
    }

    setStatWithPulse('obBlueGrubs', ig.blueStats.grubs || 0);
    setStatWithPulse('obRedGrubs', ig.redStats.grubs || 0);
    renderEarnedDragons('obBlueDragons', ig.blueStats.dragons);
    renderEarnedDragons('obRedDragons', ig.redStats.dragons);
    document.getElementById('obMatchClock').textContent = WB.formatClock(gameTime);

    const ppBar = document.getElementById('powerPlayBar');
    if (ig.powerPlay && ig.powerPlay.active) {
      ppBar.classList.remove('hidden');
      document.getElementById('cppTeam').textContent = ig.powerPlay.side === 'red' ? red.tag : blue.tag;
      const swing = Number(ig.powerPlay.goldSwing || 0);
      document.getElementById('cppGold').textContent = `${swing >= 0 ? '+' : ''}${swing.toLocaleString()}G`;
      document.getElementById('cppTime').textContent = WB.formatClock(ig.powerPlay.remainingSec);
    } else {
      ppBar.classList.add('hidden');
    }

    if (opts.showGoldGraph) {
      renderGoldGraph(ig.goldHistory, blue.tag, red.tag, totalDiff, theme);
    }

    // 4.5 实时击杀/中立资源播报、成装更新播报、以及开局 0:00~1:35 自动符文展示
    const liveFeedEnabled = opts.showLiveFeed !== false;
    const itemAlertsEnabled = opts.showItemAlerts !== false;
    renderObjectiveRibbon(ig.objectiveBanner, blue.tag, red.tag, version, liveFeedEnabled);
    renderLiveFeed(ig.liveFeed, version, liveFeedEnabled);
    renderItemAlerts(ig.itemAlerts, version, itemAlertsEnabled);

    const runesMode = opts.showRunesMode || 'auto';
    const hasRuneData = (ig.bluePlayers || []).some((p) => p?.runes?.keystone?.icon || (p?.runes?.allSix && p.runes.allSix.length > 0));
    const shouldShowRunes =
      hasRuneData &&
      (runesMode === 'show' ||
        (runesMode === 'auto' && gameTime >= 1 && gameTime <= 55 && !ig.firstBloodHappened));
    syncDockRunesTransition(shouldShowRunes, gameTime, runesMode);

    // 5. 底部黑曜铂金 5v5 对位栏
    const metricMode = opts.centerMetric || 'goldDiff';
    const flashMap = itemAlertsEnabled ? (ig.recentItemFlash || {}) : {};

    for (let i = 0; i < 5; i++) {
      const rv = rowViews[i];
      const bp = ig.bluePlayers[i];
      const rp = ig.redPlayers[i];
      updateHalf(rv.blue, bp, version, true, 'blue', i, flashMap);
      updateHalf(rv.red, rp, version, false, 'red', i, flashMap);

      if (bp && rp) {
        const diff = metricMode === 'csDiff'
          ? Number(bp.cs || 0) - Number(rp.cs || 0)
          : Number(bp.gold || 0) - Number(rp.gold || 0);
        const threshold = metricMode === 'csDiff' ? 1 : 50;

        rv.diffCell.classList.remove('lead-blue', 'lead-red');
        if (Math.abs(diff) < threshold) {
          rv.diffCell.innerHTML = `<span class="diff-even-ico">${WB.roleSvg(rv.role, true)}</span>`;
        } else {
          rv.diffCell.classList.add(diff > 0 ? 'lead-blue' : 'lead-red');
          rv.diffCell.textContent = WB.formatDiffShort(diff);
        }
      }
    }
  }

  WB.connectStateStream(renderState);
})();
