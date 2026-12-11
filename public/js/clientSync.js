/**
 * 前端公共同步、自定义主题注入与 100% 官方原版 Riot/CommunityDragon 图标资源库
 * 全部图标均为从 Riot 官方客户端 / LoLEsports CDN 原样提取的真实文件 (/assets/icons/)
 */
window.WorldsBroadcast = (function () {
  function fitBroadcastCanvas(canvasEl, edgeToEdge = false) {
    if (!canvasEl) return;
    const apply = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const scaleX = vw / 1920;
      const scaleY = vh / 1080;
      const scale = Math.min(scaleX, scaleY);
      if (edgeToEdge && scale > 0) {
        // 局内 OB 模式：自适应任意屏幕比例 (16:9 / 16:10 / 21:9 / 2K / 4K)，顶栏与底栏严丝合缝贴边，零黑边留白
        canvasEl.style.width = `${vw / scale}px`;
        canvasEl.style.height = `${vh / scale}px`;
        canvasEl.style.transform = `scale(${scale})`;
      } else {
        const offsetX = Math.max(0, (vw - 1920 * scale) / 2);
        const offsetY = Math.max(0, (vh - 1080 * scale) / 2);
        canvasEl.style.width = '1920px';
        canvasEl.style.height = '1080px';
        canvasEl.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
      }
    };
    window.addEventListener('resize', apply);
    apply();
  }

  function applyThemeVariables(theme = {}) {
    const root = document.documentElement;
    if (theme.blueColor) root.style.setProperty('--blue-core', theme.blueColor);
    if (theme.redColor) root.style.setProperty('--red-core', theme.redColor);
    if (theme.panelOpacity !== undefined) {
      root.style.setProperty('--panel-opacity', String(theme.panelOpacity));
    }
    if (theme.obTopScale) {
      root.style.setProperty('--ob-top-scale', String(Number(theme.obTopScale) / 100));
    }
    if (theme.obBottomScale) {
      root.style.setProperty('--ob-bottom-scale', String(Number(theme.obBottomScale) / 100));
    }
    if (theme.obBottomOffset !== undefined) {
      root.style.setProperty('--ob-bottom-offset', `${Number(theme.obBottomOffset || 0)}px`);
    }
  }

  function connectStateStream(onStateUpdate) {
    const handle = (st) => {
      if (st && st.theme) applyThemeVariables(st.theme);
      onStateUpdate(st);
    };

    // 同源 iframe (如中控台内的 BP/OB 监看框) 直接复用父页面单条 SSE 总线，
    // 彻底避免多条 EventSource 占满浏览器对 localhost:3500 的 6 并发连接上限导致点击/切图排队卡顿
    try {
      if (window.self !== window.top && window.parent && window.parent.__WORLDS_STATE_BUS__) {
        const bus = window.parent.__WORLDS_STATE_BUS__;
        bus.listeners.add(handle);
        if (bus.lastState) handle(bus.lastState);
        window.addEventListener('beforeunload', () => bus.listeners.delete(handle));
        return;
      }
    } catch (_) {}

    const bus = window.__WORLDS_STATE_BUS__ || {
      listeners: new Set(),
      lastState: null,
      started: false
    };
    window.__WORLDS_STATE_BUS__ = bus;
    bus.listeners.add(handle);
    if (bus.lastState) handle(bus.lastState);
    if (bus.started) return;
    bus.started = true;

    let es = null;
    let retryTimer = null;

    const dispatch = (st) => {
      if (st && st.bootId) {
        if (bus.bootId && bus.bootId !== st.bootId) {
          bus.bootId = st.bootId;
          window.location.reload();
          return;
        }
        bus.bootId = st.bootId;
      }
      bus.lastState = st;
      for (const fn of bus.listeners) {
        try { fn(st); } catch (err) { console.error('[State Listener Error]', err); }
      }
    };

    const connect = () => {
      if (es) {
        try { es.close(); } catch (_) {}
      }
      es = new EventSource('/api/events');
      es.onmessage = (ev) => {
        try {
          dispatch(JSON.parse(ev.data));
        } catch (err) {
          console.error('[SSE Parse Error]', err);
        }
      };
      es.onerror = () => {
        try { es.close(); } catch (_) {}
        clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, 1800);
      };
    };

    fetch('/api/state')
      .then((r) => r.json())
      .then((st) => dispatch(st))
      .catch(() => {});

    connect();
  }

  function proxyCdnUrl(remoteUrl) {
    if (!remoteUrl) return '';
    return `/cdn-proxy?v=4&url=${encodeURIComponent(remoteUrl)}`;
  }

  function champSquareUrl(champId, version = '16.23.1') {
    if (!champId) return '';
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${champId}.png`);
  }

  function champLoadingUrl(champId) {
    if (!champId) return '';
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/img/champion/loading/${champId}_0.jpg`);
  }

  function champSplashUrl(champId) {
    if (!champId) return '';
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/img/champion/splash/${champId}_0.jpg`);
  }

  function spellIconUrl(spellId, version = '16.23.1') {
    const id = spellId || 'SummonerFlash';
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/${version}/img/spell/${id}.png`);
  }

  function itemIconUrl(itemId, version = '16.23.1') {
    if (!itemId || Number(itemId) <= 0) return '';
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/${version}/img/item/${itemId}.png`);
  }

  function runeIconUrl(iconPath) {
    if (!iconPath) return '';
    if (String(iconPath).startsWith('http')) return proxyCdnUrl(iconPath);
    return proxyCdnUrl(`https://ddragon.leagueoflegends.com/cdn/img/${iconPath}`);
  }

  function formatClock(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds || 0)));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function formatGoldK(gold) {
    const g = Number(gold || 0);
    return `${(g / 1000).toFixed(1)}K`;
  }

  function formatDiffShort(diff) {
    const abs = Math.abs(Math.round(Number(diff || 0)));
    if (abs >= 1000) return `${(abs / 1000).toFixed(1)}K`;
    return String(abs);
  }

  // 直接采用从 Riot 官方客户端 rcp-fe-lol-champ-select/global/default/svg/ 原样提取的 5 路矢量路径 (一字未改)
  const OFFICIAL_ROLE_FULL = {
    TOP: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path opacity="0.38" fill="currentColor" fill-rule="evenodd" d="M21,14H14v7h7V14Zm5-3V26L11.014,26l-4,4H30V7.016Z"/><polygon fill="currentColor" points="4 4 4.003 28.045 9 23 9 9 23 9 28.045 4.003 4 4"/></svg>`,
    JGL: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path fill="currentColor" fill-rule="evenodd" d="M25,3c-2.128,3.3-5.147,6.851-6.966,11.469A42.373,42.373,0,0,1,20,20a27.7,27.7,0,0,1,1-3C21,12.023,22.856,8.277,25,3ZM13,20c-1.488-4.487-4.76-6.966-9-9,3.868,3.136,4.422,7.52,5,12l3.743,3.312C14.215,27.917,16.527,30.451,17,31c4.555-9.445-3.366-20.8-8-28C11.67,9.573,13.717,13.342,13,20Zm8,5a15.271,15.271,0,0,1,0,2l4-4c0.578-4.48,1.132-8.864,5-12C24.712,13.537,22.134,18.854,21,25Z"/></svg>`,
    MID: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path opacity="0.38" fill="currentColor" fill-rule="evenodd" d="M30,12.968l-4.008,4L26,26H17l-4,4H30ZM16.979,8L21,4H4V20.977L8,17,8,8h8.981Z"/><polygon fill="currentColor" points="25 4 4 25 4 30 9 30 30 9 30 4 25 4"/></svg>`,
    BOT: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path opacity="0.38" fill="currentColor" fill-rule="evenodd" d="M13,20h7V13H13v7ZM4,4V26.984l3.955-4L8,8,22.986,8l4-4H4Z"/><polygon fill="currentColor" points="29.997 5.955 25 11 25 25 11 25 5.955 29.997 30 30 29.997 5.955"/></svg>`,
    SUP: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><path fill="currentColor" fill-rule="evenodd" d="M26,13c3.535,0,8-4,8-4H23l-3,3,2,7,5-2-3-4h2ZM22,5L20.827,3H13.062L12,5l5,6Zm-5,9-1-1L13,28l4,3,4-3L18,13ZM11,9H0s4.465,4,8,4h2L7,17l5,2,2-7Z"/></svg>`
  };

  // 官方原版极简高亮层 (仅保留官方 SVG 中的 active 主体，1:1 匹配顶栏 5 路圆环)
  const OFFICIAL_ROLE_COMPACT = {
    TOP: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><polygon fill="currentColor" points="4 4 4.003 28.045 9 23 9 9 23 9 28.045 4.003 4 4"/></svg>`,
    JGL: OFFICIAL_ROLE_FULL.JGL,
    MID: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><polygon fill="currentColor" points="25 4 4 25 4 30 9 30 30 9 30 4 25 4"/></svg>`,
    BOT: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><polygon fill="currentColor" points="29.997 5.955 25 11 25 25 11 25 5.955 29.997 30 30 29.997 5.955"/></svg>`,
    SUP: OFFICIAL_ROLE_FULL.SUP
  };

  // Riot LoLEsports 官方原版召唤师徽章 (/assets/icons/worlds_logo.png)
  const OFFICIAL_WORLDS_EMBLEM_HTML = `<img src="/assets/icons/worlds_logo.png" class="official-worlds-logo" alt="Worlds" />`;

  // Riot 客户端原版野怪图标文件 (/assets/icons/) + 对应广播底色方框
  const VOID_MONSTERS = {
    voidgrubs: {
      name: '虚空巢虫',
      bg: '#21153b',
      img: '/assets/icons/voidgrubs.png'
    },
    herald: {
      name: '峡谷先锋',
      bg: '#21153b',
      img: '/assets/icons/herald.png'
    },
    baron: {
      name: '纳什男爵',
      bg: '#21153b',
      img: '/assets/icons/baron.png'
    }
  };

  // Riot 客户端原版 6 大元素亚龙 + 远古巨龙真实图标 (去掉几何金属徽章，全程使用正经官方元素龙原图)
  const DRAGON_ELEMENTS = {
    elemental: {
      name: '元素亚龙',
      bg: '#3b1e0e',
      img: '/assets/icons/dragon_infernal.png'
    },
    infernal: {
      name: '炼狱亚龙',
      bg: '#3b1e0e',
      img: '/assets/icons/dragon_infernal.png'
    },
    ocean: {
      name: '海洋亚龙',
      bg: '#183633',
      img: '/assets/icons/dragon_ocean.png'
    },
    cloud: {
      name: '云端亚龙',
      bg: '#1f3340',
      img: '/assets/icons/dragon_cloud.png'
    },
    hextech: {
      name: '海克斯科技亚龙',
      bg: '#17343d',
      img: '/assets/icons/dragon_hextech.png'
    },
    chemtech: {
      name: '炼金科技亚龙',
      bg: '#2e3f14',
      img: '/assets/icons/dragon_chemtech.png'
    },
    mountain: {
      name: '山脉亚龙',
      bg: '#382711',
      img: '/assets/icons/dragon_mountain.png'
    },
    elder: {
      name: '远古巨龙',
      bg: '#2a2238',
      img: '/assets/icons/dragon_elder.png'
    }
  };

  // 顶栏战略图标：防御塔使用 Riot 官方原版 tower.png
  const OBJECTIVE_HTML = {
    tower: `<img src="/assets/icons/tower.png" class="official-obj-img" alt="Tower" />`,
    coins: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14.5 4.5C11.2 4.5 8 7.1 6.2 10.8C4.4 14.5 5.4 18.2 8.8 19.3C12.2 20.4 16.5 18.4 18.5 14.5C20.5 10.6 18.8 5.2 14.5 4.5ZM12.8 15.6C10.5 16.2 8.7 15.1 9.1 13.1C9.5 11.1 11.7 9.4 14 9.1C16.2 8.8 17.5 10.2 17 12.2C16.5 14.1 14.8 15.1 12.8 15.6Z"/></svg>`,
    feats: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L20 6V12.5C20 17.2 16.6 20.8 12 22C7.4 20.8 4 17.2 4 12.5V6L12 2ZM12 6.8L9.6 11.6L12 16.8L14.4 11.6L12 6.8Z"/></svg>`
  };

  function getVoidMonsterInfo(kind) {
    return VOID_MONSTERS[kind] || VOID_MONSTERS.herald;
  }

  function getDragonInfo(type) {
    const key = String(type || 'infernal').toLowerCase();
    return DRAGON_ELEMENTS[key] || DRAGON_ELEMENTS.infernal;
  }

  function renderBrandEmblemHtml(theme = {}) {
    if (theme.showBrandLogo === false) return '';
    if (theme.brandLogoUrl) {
      return `<img src="${theme.brandLogoUrl}" class="custom-brand-img" alt="" />`;
    }
    return OFFICIAL_WORLDS_EMBLEM_HTML;
  }

  function roleSvg(role, compact = false) {
    const key = String(role || 'TOP').toUpperCase();
    const map = compact ? OFFICIAL_ROLE_COMPACT : OFFICIAL_ROLE_FULL;
    return map[key] || map.TOP;
  }

  return {
    fitBroadcastCanvas,
    applyThemeVariables,
    connectStateStream,
    champSquareUrl,
    champLoadingUrl,
    champSplashUrl,
    spellIconUrl,
    itemIconUrl,
    runeIconUrl,
    formatClock,
    formatGoldK,
    formatDiffShort,
    roleSvg,
    getVoidMonsterInfo,
    getDragonInfo,
    renderBrandEmblemHtml,
    SUMMONERS_CUP_SVG: OFFICIAL_WORLDS_EMBLEM_HTML,
    SUMMONER_EMBLEM_SVG: OFFICIAL_WORLDS_EMBLEM_HTML,
    DEFAULT_LEAGUE_EMBLEM_SVG: OFFICIAL_WORLDS_EMBLEM_HTML,
    OBJECTIVE_SVGS: OBJECTIVE_HTML,
    VOID_MONSTERS,
    DRAGON_ELEMENTS
  };
})();
