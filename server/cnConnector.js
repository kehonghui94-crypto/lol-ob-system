const https = require('https');
const fs = require('fs');
const path = require('path');
const { exec, execFileSync, spawn } = require('child_process');
const {
  TIER3_BOOTS_IDS,
  ALL_BOOTS_IDS,
  JUNGLE_EGG_IDS,
  SUPPORT_FINAL_IDS,
  SUPPORT_ALL_IDS
} = require('./ddragon');

const insecureAgent = new https.Agent({ rejectUnauthorized: false });

const COMMON_CN_LOCKFILES = [
  'C:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
  'D:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
  'E:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
  'F:\\WeGameApps\\英雄联盟\\LeagueClient\\lockfile',
  'C:\\WeGameApps\\lol\\LeagueClient\\lockfile',
  'D:\\WeGameApps\\lol\\LeagueClient\\lockfile',
  'E:\\WeGameApps\\lol\\LeagueClient\\lockfile',
  'F:\\WeGameApps\\lol\\LeagueClient\\lockfile',
  'C:\\WeGameApps\\LOL\\LeagueClient\\lockfile',
  'D:\\WeGameApps\\LOL\\LeagueClient\\lockfile',
  'E:\\WeGameApps\\LOL\\LeagueClient\\lockfile',
  'D:\\英雄联盟\\LeagueClient\\lockfile',
  'E:\\英雄联盟\\LeagueClient\\lockfile',
  'D:\\LOL\\LeagueClient\\lockfile',
  'E:\\LOL\\LeagueClient\\lockfile'
];

const ROLE_ORDER = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
const ROLE_SHORT = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];

function httpsGetJson(url, headers = {}, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { agent: insecureAgent, headers, timeout: timeoutMs },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Timeout')));
  });
}

class CnLeagueConnector {
  constructor(ddragon, onStatePatch) {
    this.ddragon = ddragon;
    this.onStatePatch = onStatePatch;
    this.enabled = true;
    this.customClientDir = '';
    this.lcuAuth = null; // { port, token, source }
    this.status = {
      lcuConnected: false,
      inGameConnected: false,
      gameflowPhase: 'None',
      needAdminHint: false,
      lastMessage: '等待检测国服英雄联盟客户端...',
      lcuPort: null
    };

    // 局内实时中立资源、击杀与装备更新转播引擎状态
    this.lastGameTime = 0;
    this.matchInitialized = false;
    this.lastRosterSig = '';
    this.matchEventArchive = new Map();
    this.lastR3dLogCheckAt = 0;
    this.r3dSwiftplayConfirmed = false;
    this.detectedStartGold = null; // 自动锁定本局起始经济: 500 (标准峡谷/自建房) 或 1400 (2026 快速模式 Swiftplay / 大乱斗)
    this.isSwiftplayDetected = false;
    this.playerPeakGold = new Map();
    this.baronSnapshot = null; // { side: 'blue'|'red', killTime: number, startGoldDiff: number }
    this.elderSnapshot = null;
    this.firstBloodHappened = false;
    this.seenEventIds = new Set();
    this.prevPlayerItems = new Map();
    this.liveFeed = [];
    this.itemAlerts = [];
    this.activeObjectiveBanner = null;
    this.recentItemFlash = {};
    this.feedSeq = 1;
    this.manualDragonOverride = '';
    this.lastDetectedTerrain = '';
    this.lastDragonKillCount = 0;
    this.prevTerrainElem = '';
    this.prevRawTerrainSeen = false;
    this.loggedSeenEventNames = new Set();

    // 自建房观战位选手名单与 LCU SummonerId 缓存 (确保 BP 阶段 100% 显示真实选手 ID)
    this.summonerNameCache = new Map();
    this.pendingSummonerLookups = new Set();
    this.lobbyBlueNames = [];
    this.lobbyRedNames = [];
    this.registryLockfilePaths = [];
    this._registryChecked = false;

    this._discoverTimer = null;
    this._pollTimer = null;
    this._busy = false;
    this._lastChampSelectSig = '';

    // 游戏内原生顶栏实时经济识别器 (PrintWindow + WinRT OCR 闭环反馈校准)
    this._goldReaderProc = null;
    this._goldReaderRestartTimer = null;
    this._goldReaderStopped = false;
    this.nativeScreenGold = null; // { blue: number, red: number, receivedAt: number }
    this.calibratedTeamBias = { blue: 0, red: 0, atGameTime: -1, active: false };
  }

  start() {
    this._goldReaderStopped = false;
    this._discoverLcu();
    this._startGoldReader();
    this._discoverTimer = setInterval(() => this._discoverLcu(), 3500);
    this._pollTimer = setInterval(() => this._pollLoop(), 250);
  }

  stop() {
    this._goldReaderStopped = true;
    if (this._discoverTimer) clearInterval(this._discoverTimer);
    if (this._pollTimer) clearInterval(this._pollTimer);
    this._stopGoldReader();
  }

  _ensureGoldReaderBinary() {
    const scriptsDir = path.join(__dirname, '..', 'scripts');
    const exePath = path.join(scriptsDir, 'LoL-Gold-Reader.exe');
    const csPath = path.join(scriptsDir, 'GoldReader.cs');
    if (fs.existsSync(exePath)) return exePath;
    if (!fs.existsSync(csPath)) return '';
    try {
      const netDir = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';
      const csc = path.join(netDir, 'csc.exe');
      const winmd = 'C:\\Windows\\System32\\WinMetadata';
      if (!fs.existsSync(csc) || !fs.existsSync(path.join(winmd, 'Windows.Media.winmd'))) return '';
      execFileSync(csc, [
        '/nologo',
        '/optimize+',
        '/target:exe',
        `/out:${exePath}`,
        `/r:${path.join(netDir, 'System.Runtime.dll')}`,
        `/r:${path.join(netDir, 'System.Runtime.WindowsRuntime.dll')}`,
        `/r:${path.join(netDir, 'System.Drawing.dll')}`,
        `/r:${path.join(winmd, 'Windows.Foundation.winmd')}`,
        `/r:${path.join(winmd, 'Windows.Globalization.winmd')}`,
        `/r:${path.join(winmd, 'Windows.Graphics.winmd')}`,
        `/r:${path.join(winmd, 'Windows.Media.winmd')}`,
        `/r:${path.join(winmd, 'Windows.Storage.winmd')}`,
        csPath
      ], { timeout: 12000, windowsHide: true });
      return fs.existsSync(exePath) ? exePath : '';
    } catch (_) {
      return '';
    }
  }

  _startGoldReader() {
    if (process.platform !== 'win32' || this._goldReaderProc || this._goldReaderStopped) return;
    const exePath = this._ensureGoldReaderBinary();
    if (!exePath) return;

    try {
      const proc = spawn(exePath, ['--interval', '900'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true
      });
      this._goldReaderProc = proc;

      let stdoutBuf = '';
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let nl;
        while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (!line || line[0] !== '{') continue;
          try {
            const msg = JSON.parse(line);
            if (msg && msg.ok && Number(msg.blueGold) >= 2200 && Number(msg.redGold) >= 2200) {
              this.updateNativeScreenGold(Number(msg.blueGold), Number(msg.redGold));
            }
          } catch (_) {}
        }
      });

      proc.on('exit', () => {
        this._goldReaderProc = null;
        if (!this._goldReaderStopped) {
          clearTimeout(this._goldReaderRestartTimer);
          this._goldReaderRestartTimer = setTimeout(() => this._startGoldReader(), 5000);
        }
      });
      proc.on('error', () => {
        this._goldReaderProc = null;
      });
    } catch (_) {
      this._goldReaderProc = null;
    }
  }

  _stopGoldReader() {
    clearTimeout(this._goldReaderRestartTimer);
    if (this._goldReaderProc) {
      try { this._goldReaderProc.kill(); } catch (_) {}
      this._goldReaderProc = null;
    }
  }

  updateNativeScreenGold(blueGold, redGold) {
    const b = Math.round(Number(blueGold || 0));
    const r = Math.round(Number(redGold || 0));
    if (b < 2200 || b > 200000 || r < 2200 || r > 200000) return;
    this.nativeScreenGold = {
      blue: b,
      red: r,
      receivedAt: Date.now()
    };
  }

  _calibrateTeamPlayersToTarget(players, targetTeamGold) {
    if (!Array.isArray(players) || !players.length || !(targetTeamGold > 0)) return;
    const rawSum = players.reduce((s, p) => s + p.gold, 0);
    const delta = Math.round(targetTeamGold - rawSum);
    if (Math.abs(delta) < 25) return;

    if (delta > 0) {
      const weights = players.map((p) => Math.max(200, p.kills * 280 + p.assists * 110 + p.cs * 18 + 400));
      const wSum = weights.reduce((a, b) => a + b, 0) || 1;
      let distributed = 0;
      players.forEach((p, i) => {
        const add = i === players.length - 1 ? (delta - distributed) : Math.round((delta * weights[i]) / wSum);
        p.gold += add;
        distributed += add;
      });
    } else {
      const needCut = -delta;
      const headrooms = players.map((p) => Math.max(0, p.gold - Math.max(this.detectedStartGold || 500, p.itemGold || 0)));
      const hSum = headrooms.reduce((a, b) => a + b, 0);
      if (hSum > 0) {
        let cutSoFar = 0;
        players.forEach((p, i) => {
          const maxCutHere = headrooms[i];
          const desired = i === players.length - 1 ? (needCut - cutSoFar) : Math.round((needCut * headrooms[i]) / hSum);
          const actualCut = Math.max(0, Math.min(maxCutHere, desired));
          p.gold -= actualCut;
          cutSoFar += actualCut;
        });
        // 若仍有微量余额，从仍有余量的选手扣减或均摊（保留装备底线 92% 容忍商店出售折损）
        let rem = needCut - cutSoFar;
        if (rem > 0) {
          const per = Math.floor(rem / players.length);
          players.forEach((p, i) => {
            const extra = i === players.length - 1 ? (rem - per * (players.length - 1)) : per;
            p.gold = Math.max(Math.round((p.itemGold || 0) * 0.88), p.gold - extra);
          });
        }
      }
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    this.onStatePatch({
      connector: { ...this.status, enabled: this.enabled }
    });
  }

  setCustomClientDir(dirPath) {
    this.customClientDir = String(dirPath || '').trim();
    this._discoverLcu();
  }

  _findCandidateLogDirs() {
    const dirs = [];
    const addRoot = (rootDir) => {
      if (!rootDir) return;
      const clean = rootDir.replace(/[\\\/]+$/, '');
      dirs.push(path.join(clean, 'Game', 'Logs', 'LeagueClient Logs'));
      dirs.push(path.join(clean, 'Logs', 'LeagueClient Logs'));
      // 若用户绑定的是 ...\LeagueClient 目录，自动上溯一级找 ..\Game\Logs\LeagueClient Logs
      dirs.push(path.join(clean, '..', 'Game', 'Logs', 'LeagueClient Logs'));
    };

    if (this.customClientDir) addRoot(this.customClientDir);
    for (const regFile of this.registryLockfilePaths) {
      addRoot(path.dirname(path.dirname(regFile)));
    }
    for (const drv of ['C:', 'D:', 'E:', 'F:']) {
      const wgRoot = path.join(drv, '\\WeGameApps');
      try {
        if (fs.existsSync(wgRoot)) {
          for (const sub of fs.readdirSync(wgRoot)) {
            addRoot(path.join(wgRoot, sub));
          }
        }
      } catch (_) {}
      addRoot(path.join(drv, '\\英雄联盟'));
      addRoot(path.join(drv, '\\LOL'));
      addRoot(path.join(drv, '\\lol'));
    }

    const uniq = [];
    const seen = new Set();
    for (const d of dirs) {
      const norm = path.normalize(d);
      const key = norm.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        uniq.push(norm);
      }
    }
    return uniq;
  }

  async _tryConnectFromUxLogs() {
    const logDirs = this._findCandidateLogDirs();
    const candidates = [];

    for (const dir of logDirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        const files = fs.readdirSync(dir).filter((f) => f.endsWith('_LeagueClientUx.log'));
        for (const f of files) {
          const full = path.join(dir, f);
          try {
            const st = fs.statSync(full);
            candidates.push({ full, mtimeMs: st.mtimeMs });
          } catch (_) {}
        }
      } catch (_) {}
    }

    if (candidates.length === 0) return false;
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

    // 校验最近 3 份日志中哪一份对应的 LCU 本地 HTTPS 端口当前确实在线
    for (const item of candidates.slice(0, 3)) {
      try {
        const fd = fs.openSync(item.full, 'r');
        const buf = Buffer.alloc(16384);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const head = buf.subarray(0, bytesRead).toString('utf8');
        const portMatch = head.match(/--app-port=(\d+)/);
        const tokenMatch = head.match(/--remoting-auth-token=([\w-]+)/);
        if (!portMatch || !tokenMatch) continue;

        const port = portMatch[1];
        const token = tokenMatch[1];
        const authHeader = 'Basic ' + Buffer.from(`riot:${token}`).toString('base64');
        // 实测 LCU 端口是否存活，彻底防止连到已关闭的旧日志
        await httpsGetJson(`https://127.0.0.1:${port}/lol-gameflow/v1/gameflow-phase`, { Authorization: authHeader }, 800);

        this.lcuAuth = { port, token, source: item.full };
        this._updateStatus({
          lcuConnected: true,
          needAdminHint: false,
          lcuPort: Number(port),
          lastMessage: `已自动连接国服 LCU 大厅客户端 (端口 ${port})，随时监听自建房与 BP 状态`
        });
        return true;
      } catch (_) {
        // 该日志对应的客户端已关闭，继续检查下一条
      }
    }
    return false;
  }

  async _discoverLcu() {
    if (!this.enabled) return;

    // 若当前已有连接，先静默验活；若仍在线直接返回，避免反复扫盘
    if (this.lcuAuth) {
      try {
        const authHeader = 'Basic ' + Buffer.from(`riot:${this.lcuAuth.token}`).toString('base64');
        await httpsGetJson(
          `https://127.0.0.1:${this.lcuAuth.port}/lol-gameflow/v1/gameflow-phase`,
          { Authorization: authHeader },
          800
        );
        return;
      } catch (_) {
        this.lcuAuth = null;
      }
    }

    // 0. 首次运行时自动读取国服 WeGame/腾讯注册表获取真实安装路径
    if (!this._registryChecked) {
      this._registryChecked = true;
      const regCmd =
        'powershell -NoProfile -Command "$paths = @(); foreach ($k in @(\'HKCU:\\Software\\Tencent\\LOL\',\'HKLM:\\SOFTWARE\\WOW6432Node\\Tencent\\LOL\',\'HKLM:\\SOFTWARE\\Tencent\\LOL\')) { $v = (Get-ItemProperty -Path $k -ErrorAction SilentlyContinue).InstallPath; if ($v) { $paths += $v } }; $paths -join \';\'"';
      exec(regCmd, { timeout: 2500, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return;
        const found = String(stdout)
          .trim()
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const baseDir of found) {
          this.registryLockfilePaths.push(path.join(baseDir, 'LeagueClient', 'lockfile'));
          this.registryLockfilePaths.push(path.join(baseDir, 'lockfile'));
        }
      });
    }

    // 1. 优先尝试读取非空 lockfile
    const candidateFiles = [];
    if (this.customClientDir) {
      candidateFiles.push(
        this.customClientDir.endsWith('lockfile')
          ? this.customClientDir
          : path.join(this.customClientDir, 'lockfile')
      );
      candidateFiles.push(path.join(this.customClientDir, 'LeagueClient', 'lockfile'));
    }
    candidateFiles.push(...this.registryLockfilePaths);
    candidateFiles.push(...COMMON_CN_LOCKFILES);

    for (const drv of ['C:', 'D:', 'E:', 'F:']) {
      const wgRoot = path.join(drv, '\\WeGameApps');
      try {
        if (fs.existsSync(wgRoot)) {
          for (const sub of fs.readdirSync(wgRoot)) {
            candidateFiles.push(path.join(wgRoot, sub, 'LeagueClient', 'lockfile'));
          }
        }
      } catch (_) {}
    }

    for (const file of candidateFiles) {
      try {
        if (fs.existsSync(file)) {
          const content = fs.readFileSync(file, 'utf8').trim();
          const parts = content.split(':');
          if (parts.length >= 5) {
            this.lcuAuth = { port: parts[2], token: parts[3], source: file };
            this._updateStatus({
              lcuConnected: true,
              needAdminHint: false,
              lcuPort: Number(parts[2]),
              lastMessage: `已自动连接国服客户端 (${file} · 端口 ${parts[2]})`
            });
            return;
          }
        }
      } catch (_) {}
    }

    // 2. 国服 2026 专属直连：读取 Riot 官方 LeagueClientUx.log 并实测 LCU 端口存活 (零权限隔离、免提权)
    const connectedByLog = await this._tryConnectFromUxLogs();
    if (connectedByLog) return;

    // 3. 兜底：通过 PowerShell Get-CimInstance 读取 LeagueClientUx.exe 参数 (兼容 Win10 & Win11)
    const psCmd =
      'powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter \\"Name=\'LeagueClientUx.exe\'\\" -ErrorAction SilentlyContinue; if ($p) { if ($p.CommandLine) { Write-Output $p.CommandLine } else { Write-Output \'NO_CMDLINE_ADMIN_REQUIRED\' } } else { Write-Output \'NOT_RUNNING\' }"';

    exec(psCmd, { timeout: 3000, windowsHide: true }, (err, stdout) => {
      if (err) return;
      const out = String(stdout || '').trim();
      if (!out || out === 'NOT_RUNNING') {
        this.lcuAuth = null;
        if (this.status.lcuConnected || this.status.needAdminHint) {
          this._updateStatus({
            lcuConnected: false,
            gameflowPhase: 'None',
            needAdminHint: false,
            lcuPort: null,
            lastMessage: '未检测到运行中的国服英雄联盟大厅客户端 (随时开启客户端即可自动连接)'
          });
        }
        return;
      }

      if (out.includes('NO_CMDLINE_ADMIN_REQUIRED')) {
        this.lcuAuth = null;
        this._updateStatus({
          lcuConnected: false,
          needAdminHint: true,
          lcuPort: null,
          lastMessage: '已检测到国服客户端，请在右侧绑定您的游戏安装目录 (如 D:\\WeGameApps\\lol) 即可免管理员直连'
        });
        return;
      }

      const portMatch = out.match(/--app-port=(\d+)/);
      const tokenMatch = out.match(/--remoting-auth-token=([\w-]+)/);
      if (portMatch && tokenMatch) {
        this.lcuAuth = {
          port: portMatch[1],
          token: tokenMatch[1],
          source: 'LeagueClientUx.exe'
        };
        this._updateStatus({
          lcuConnected: true,
          needAdminHint: false,
          lcuPort: Number(portMatch[1]),
          lastMessage: `已自动连接国服 LCU 客户端 (端口 ${portMatch[1]})，正在实时监听自定义房间状态`
        });
      }
    });
  }

  _updateStatus(partial) {
    this.status = { ...this.status, ...partial };
    this.onStatePatch({
      connector: { ...this.status, enabled: this.enabled }
    });
  }

  async _pollLoop() {
    if (!this.enabled || this._busy) return;
    this._busy = true;
    try {
      // 1. 优先探测局内 2999 实时观战/对局接口 (只要进入游戏加载/战斗即自动接管)
      let inGameActive = false;
      try {
        const gameData = await httpsGetJson('https://127.0.0.1:2999/liveclientdata/allgamedata', {}, 850);
        if (gameData && Array.isArray(gameData.allPlayers) && gameData.allPlayers.length > 0) {
          inGameActive = true;
          if (!this.status.inGameConnected) {
            this._updateStatus({
              inGameConnected: true,
              gameflowPhase: 'InProgress',
              lastMessage: '已实时接管国服局内对局数据 (127.0.0.1:2999)'
            });
          }
          this._handleLiveGameData(gameData);
        }
      } catch (_) {
        if (this.status.inGameConnected) {
          this.baronSnapshot = null;
          this.elderSnapshot = null;
          this._updateStatus({
            inGameConnected: false,
            lastMessage: this.lcuAuth
              ? `局内对局已关闭，继续监听国服大厅房间 (端口 ${this.lcuAuth.port})`
              : '对局已关闭，等待下一次客户端或对局开启...'
          });
          this.onStatePatch({ activeScene: 'idle' });
        }
      }

      // 2. 非局内时，通过 LCU 实时追踪自定义房间生命周期 (Lobby -> ChampSelect -> 关闭/秒退 -> Idle)
      if (!inGameActive && this.lcuAuth) {
        await this._pollLcuGameflow();
      }
    } finally {
      this._busy = false;
    }
  }

  async _pollLcuGameflow() {
    const authHeader = 'Basic ' + Buffer.from(`riot:${this.lcuAuth.token}`).toString('base64');
    const base = `https://127.0.0.1:${this.lcuAuth.port}`;
    const headers = { Authorization: authHeader };

    try {
      const phase = await httpsGetJson(`${base}/lol-gameflow/v1/gameflow-phase`, headers, 800);
      const prevPhase = this.status.gameflowPhase;

      if (phase !== prevPhase) {
        this._updateStatus({
          gameflowPhase: phase,
          lastMessage: `国服客户端状态: ${this._phaseCnLabel(phase)} (端口 ${this.lcuAuth.port})`
        });
      }

      if (phase === 'ChampSelect') {
        await this._pollChampSelect(base, headers);
      } else if (phase === 'Lobby') {
        // 自定义房间开启、尚未点开始选人：提前自动同步房间内蓝红两队真实选手 ID
        await this._pollCustomLobby(base, headers);
        if (prevPhase === 'ChampSelect') {
          // 有人秒退或房主中止选人回到大厅 -> 自动切换回待机并清空上次未完 BP
          this.onStatePatch({ activeScene: 'idle' });
        }
      } else if (phase === 'None' || phase === 'EndOfGame' || phase === 'PreEndOfGame') {
        if (prevPhase === 'ChampSelect' || prevPhase === 'InProgress') {
          this.onStatePatch({ activeScene: 'idle' });
        }
      }
    } catch (_) {
      // LCU 客户端如果被关闭，下轮 discover 会自动重置
    }
  }

  _phaseCnLabel(phase) {
    const map = {
      None: '大厅空闲',
      Lobby: '自定义房间已开启 (等待开始选人)',
      Matchmaking: '匹配队列中',
      ReadyCheck: '对局确认中',
      ChampSelect: 'BP 选人进行中 (自动实时同步)',
      GameStart: '即将进入游戏加载',
      InProgress: '局内对局进行中',
      Reconnect: '等待重连对局',
      WaitingForStats: '对局结算中',
      PreEndOfGame: '结算界面',
      EndOfGame: '对局已结束'
    };
    return map[phase] || String(phase);
  }

  async _pollCustomLobby(base, headers) {
    try {
      const lobby = await httpsGetJson(`${base}/lol-lobby/v2/lobby`, headers, 800);
      const custom = lobby && lobby.gameConfig;
      if (!custom || !custom.isCustom) return;

      const t1 = Array.isArray(custom.customTeam100) ? custom.customTeam100 : [];
      const t2 = Array.isArray(custom.customTeam200) ? custom.customTeam200 : [];
      if (t1.length === 0 && t2.length === 0) return;

      const cacheMember = (m) => {
        if (!m) return;
        const nm = m.gameName || m.summonerName || '';
        if (!nm) return;
        if (m.summonerId) this.summonerNameCache.set(String(m.summonerId), nm);
        if (m.puuid) this.summonerNameCache.set(String(m.puuid), nm);
      };
      t1.forEach(cacheMember);
      t2.forEach(cacheMember);

      const blueNames = [0, 1, 2, 3, 4].map((i) => t1[i]?.gameName || t1[i]?.summonerName || `BLUE ${i + 1}`);
      const redNames = [0, 1, 2, 3, 4].map((i) => t2[i]?.gameName || t2[i]?.summonerName || `RED ${i + 1}`);
      this.lobbyBlueNames = blueNames;
      this.lobbyRedNames = redNames;

      this.onStatePatch({
        teams: {
          blue: { players: blueNames },
          red: { players: redNames }
        }
      });
    } catch (_) {}
  }

  _queueSummonerLookup(base, headers, summonerId, puuid) {
    const key = summonerId ? `id:${summonerId}` : puuid ? `puuid:${puuid}` : '';
    if (!key || this.pendingSummonerLookups.has(key)) return;
    if (summonerId && this.summonerNameCache.has(String(summonerId))) return;
    if (puuid && this.summonerNameCache.has(String(puuid))) return;

    this.pendingSummonerLookups.add(key);
    const url = summonerId
      ? `${base}/lol-summoner/v1/summoners/${summonerId}`
      : `${base}/lol-summoner/v2/summoners/puuid/${puuid}`;
    httpsGetJson(url, headers, 1000)
      .then((info) => {
        const nm = info?.gameName || info?.displayName || info?.internalName || '';
        if (nm) {
          if (summonerId) this.summonerNameCache.set(String(summonerId), nm);
          if (puuid) this.summonerNameCache.set(String(puuid), nm);
        }
      })
      .catch(() => {})
      .finally(() => {
        this.pendingSummonerLookups.delete(key);
      });
  }

  async _pollChampSelect(base, headers) {
    try {
      const session = await httpsGetJson(`${base}/lol-champ-select/v1/session`, headers, 850);
      if (!session) return;

      // 针对自建房观战位 / 无直接 gameName 的槽位异步补齐真实选手 ID
      const allSlots = [...(session.myTeam || []), ...(session.theirTeam || [])];
      for (const p of allSlots) {
        if (!p.gameName && !p.summonerName && (p.summonerId || p.puuid)) {
          this._queueSummonerLookup(base, headers, p.summonerId, p.puuid);
        }
      }

      const draftPatch = this._parseLcuChampSelect(session);
      const sig = JSON.stringify(draftPatch);
      if (sig === this._lastChampSelectSig) return;
      this._lastChampSelectSig = sig;
      this.onStatePatch({
        activeScene: 'bp',
        draft: draftPatch
      });
    } catch (_) {}
  }

  _parseLcuChampSelect(session) {
    const myTeam = Array.isArray(session.myTeam) ? session.myTeam : [];
    const theirTeam = Array.isArray(session.theirTeam) ? session.theirTeam : [];
    const isSpectator = Number(session.localPlayerCellId) === -1 || myTeam.length === 0;

    // 严格按 team === 1 (蓝方) / team === 2 (红方) 归队，完美兼容自建房观战位
    let blueRaw = [];
    let redRaw = [];
    if (myTeam.some((p) => p.team === 1) || theirTeam.some((p) => p.team === 2)) {
      blueRaw = [...myTeam, ...theirTeam].filter((p) => p.team === 1);
      redRaw = [...myTeam, ...theirTeam].filter((p) => p.team === 2);
    } else if (myTeam[0]?.team === 2) {
      blueRaw = theirTeam;
      redRaw = myTeam;
    } else {
      blueRaw = myTeam;
      redRaw = theirTeam;
    }

    const cellActionMap = new Map();
    let activeAction = null;
    const blueBans = [];
    const redBans = [];

    const blueCellIds = new Set(blueRaw.map((p) => p.cellId));
    const redCellIds = new Set(redRaw.map((p) => p.cellId));

    const isBlueActorCell = (act) => {
      if (blueCellIds.has(act.actorCellId)) return true;
      if (redCellIds.has(act.actorCellId)) return false;
      if (!isSpectator && act.isAllyAction !== undefined && blueRaw === myTeam) {
        return Boolean(act.isAllyAction);
      }
      return Number(act.actorCellId) < 5;
    };

    const actionsGroups = Array.isArray(session.actions) ? session.actions : [];
    for (const group of actionsGroups) {
      if (!Array.isArray(group)) continue;
      for (const act of group) {
        if (act.isInProgress && !activeAction) {
          activeAction = act;
        }
        if (act.type === 'ban') {
          const champ = this.ddragon.resolveChampion(act.championId);
          const item = {
            championId: champ ? champ.id : null,
            championName: champ ? champ.title : '',
            completed: Boolean(act.completed),
            active: Boolean(act.isInProgress)
          };
          if (isBlueActorCell(act)) {
            blueBans.push(item);
          } else {
            redBans.push(item);
          }
        } else if (act.type === 'pick') {
          cellActionMap.set(act.actorCellId, act);
        }
      }
    }

    const mapSidePicks = (rawList, defaultPrefix, lobbyFallbackNames) => {
      const slots = [];
      for (let i = 0; i < 5; i++) {
        const p = rawList[i] || {};
        const pickAct = cellActionMap.get(p.cellId);
        const champInput = p.championId || p.championPickIntent || (pickAct && pickAct.championId) || 0;
        const champ = this.ddragon.resolveChampion(champInput);
        const sp1 = this.ddragon.resolveSpell(p.spell1Id || 4);
        const sp2 = this.ddragon.resolveSpell(p.spell2Id || (i === 1 ? 11 : 12));
        const cachedName =
          (p.summonerId && this.summonerNameCache.get(String(p.summonerId))) ||
          (p.puuid && this.summonerNameCache.get(String(p.puuid))) ||
          '';
        const resolvedName =
          p.gameName ||
          p.summonerName ||
          cachedName ||
          (lobbyFallbackNames && lobbyFallbackNames[i]) ||
          `${defaultPrefix}${i + 1}`;
        slots.push({
          role: ROLE_SHORT[i],
          summonerName: resolvedName,
          championId: champ ? champ.id : null,
          championName: champ ? champ.title : '',
          championTitle: champ ? champ.name : '',
          locked: pickAct ? Boolean(pickAct.completed) : Boolean(p.championId),
          active: pickAct ? Boolean(pickAct.isInProgress) : false,
          spells: [sp1.id, sp2.id]
        });
      }
      return slots;
    };

    while (blueBans.length < 5) blueBans.push({ championId: null, championName: '', completed: false, active: false });
    while (redBans.length < 5) redBans.push({ championId: null, championName: '', completed: false, active: false });

    const timerSec = Math.max(0, Math.ceil(Number(session.timer?.adjustedTimeLeftInPhase || 0) / 1000));
    let activeSide = 'none';
    let phaseLabel = '1ST PICK';
    if (activeAction) {
      const isBlue = isBlueActorCell(activeAction);
      activeSide = isBlue ? 'blue' : 'red';
      phaseLabel = activeAction.type === 'ban' ? 'BAN PHASE' : 'PICK PHASE';
    } else if (String(session.timer?.phase || '') === 'FINALIZATION') {
      phaseLabel = 'FINALIZATION';
    }

    return {
      phase: phaseLabel,
      activeSide,
      timer: timerSec,
      maxTimer: 30,
      bluePicks: mapSidePicks(blueRaw, 'BLUE ', this.lobbyBlueNames),
      redPicks: mapSidePicks(redRaw, 'RED ', this.lobbyRedNames),
      blueBans: blueBans.slice(0, 5),
      redBans: redBans.slice(0, 5)
    };
  }

  setManualDragonOverride(dragonType) {
    this.manualDragonOverride = this._normalizeDragonType(dragonType);
  }

  recordManualDragonKill(side = 'blue', dragonType = '') {
    const evTime = Math.max(300, this.lastGameTime || 300);
    const dType = this._normalizeDragonType(dragonType) || this.manualDragonOverride || this.lastDetectedTerrain || 'infernal';
    // 若 35 秒内刚由地形跳变自动补录了一条合成小龙，导播手动点选则直接修正该条小龙归属与属性，避免重复记两条
    for (const [k, existing] of this.matchEventArchive.entries()) {
      if (
        (String(k).startsWith('synthetic_terrain_drake_') || String(k).startsWith('synthetic_seek_drake_')) &&
        Math.abs(Number(existing.EventTime || 0) - evTime) <= 35
      ) {
        this.matchEventArchive.delete(k);
      }
    }
    const syntheticKey = `manual_drake_${Date.now()}`;
    this.matchEventArchive.set(syntheticKey, {
      EventID: syntheticKey,
      EventName: 'DragonKill',
      EventTime: evTime,
      DragonType: dType,
      TeamSide: side === 'red' ? 'red' : 'blue',
      KillerName: side === 'red' ? 'T200_Chaos' : 'T100_Order',
      Stolen: 'False'
    });
  }

  _classifyObjectiveEvent(ev) {
    if (!ev || !ev.EventName) return '';
    const en = String(ev.EventName);
    if (
      en === 'ChampionKill' ||
      en === 'FirstBlood' ||
      en === 'Multikill' ||
      en === 'Ace' ||
      en === 'TurretKilled' ||
      en === 'InhibKilled' ||
      en === 'FirstBrick'
    ) {
      return '';
    }
    const combined = `${en} ${ev.MonsterType || ''} ${ev.VictimName || ''} ${ev.DragonType || ''}`;
    if (ev.DragonType !== undefined || /dragon|drake|sru_dragon|亚龙|巨龙/i.test(combined)) return 'dragon';
    if (/baron|worm|sru_baron|男爵/i.test(combined)) return 'baron';
    if (/herald|sru_riftherald|先锋/i.test(combined)) return 'herald';
    if (/horde|voidgrub|grub|sru_horde|巢虫/i.test(combined)) return 'grub';
    return '';
  }

  _extractEventDragonType(ev) {
    if (!ev) return '';
    return this._normalizeDragonType(ev.DragonType || ev.MonsterType || ev.VictimName || ev.EventName);
  }

  _recordDiagnosticEvents(incomingEvents) {
    if (!Array.isArray(incomingEvents) || !incomingEvents.length) return;
    let added = false;
    const samples = {};
    for (const ev of incomingEvents) {
      if (!ev || !ev.EventName) continue;
      const key = `${ev.EventName}:${ev.MonsterType || ev.DragonType || ''}`;
      if (!this.loggedSeenEventNames.has(key)) {
        this.loggedSeenEventNames.add(key);
        samples[key] = ev;
        added = true;
      }
    }
    if (!added) return;
    try {
      const cacheDir = path.join(__dirname, '.cache');
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
      const diagPath = path.join(cacheDir, 'seen_2999_events.json');
      let prev = {};
      if (fs.existsSync(diagPath)) {
        try { prev = JSON.parse(fs.readFileSync(diagPath, 'utf8')); } catch (_) {}
      }
      fs.writeFileSync(diagPath, JSON.stringify({ ...prev, ...samples }, null, 2), 'utf8');
    } catch (_) {}
  }

  _checkLatestR3dLogForMode() {
    const now = Date.now();
    if (now - this.lastR3dLogCheckAt < 4000) return this.r3dSwiftplayConfirmed;
    this.lastR3dLogCheckAt = now;
    const roots = ['D:\\WeGameApps\\lol\\Game\\Logs\\GameLogs', 'C:\\WeGameApps\\lol\\Game\\Logs\\GameLogs', 'E:\\WeGameApps\\lol\\Game\\Logs\\GameLogs'];
    if (this.customClientDir) {
      roots.unshift(path.join(this.customClientDir, '..', 'Game', 'Logs', 'GameLogs'));
    }
    for (const root of roots) {
      try {
        if (!fs.existsSync(root)) continue;
        const dirs = fs.readdirSync(root)
          .map((d) => ({ name: d, full: path.join(root, d) }))
          .sort((a, b) => b.name.localeCompare(a.name));
        if (!dirs.length) continue;
        const latestDir = dirs[0].full;
        const logFile = fs.readdirSync(latestDir).find((f) => f.endsWith('_r3dlog.txt'));
        if (!logFile) continue;
        const fullLog = path.join(latestDir, logFile);
        const st = fs.statSync(fullLog);
        if (now - st.mtimeMs > 3 * 3600 * 1000) continue;
        const fd = fs.openSync(fullLog, 'r');
        const buf = Buffer.alloc(Math.min(16384, st.size));
        fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const headTxt = buf.toString('utf8');
        this.r3dSwiftplayConfirmed = /Swiftplay/i.test(headTxt);
        return this.r3dSwiftplayConfirmed;
      } catch (_) {}
    }
    return this.r3dSwiftplayConfirmed;
  }

  _resetLiveBroadcastState(keepMode = false) {
    if (!keepMode) {
      this.detectedStartGold = null;
      this.isSwiftplayDetected = false;
      this.r3dSwiftplayConfirmed = false;
      this.lastR3dLogCheckAt = 0;
      this.matchEventArchive.clear();
      this.prevTerrainElem = '';
      this.prevRawTerrainSeen = false;
    }
    this.playerPeakGold.clear();
    if (this.nativeScreenGold && Date.now() - this.nativeScreenGold.receivedAt > 2500) {
      this.nativeScreenGold = null;
    }
    this.calibratedTeamBias = { blue: 0, red: 0, atGameTime: -1, active: false };
    this.baronSnapshot = null;
    this.elderSnapshot = null;
    this.firstBloodHappened = false;
    this.seenEventIds.clear();
    this.prevPlayerItems.clear();
    this.liveFeed = [];
    this.itemAlerts = [];
    this.activeObjectiveBanner = null;
    this.recentItemFlash = {};
    this.manualDragonOverride = '';
    this.lastDetectedTerrain = '';
    this.lastDragonKillCount = 0;
    this.prevTerrainElem = '';
    this.prevRawTerrainSeen = false;
    this.loggedSeenEventNames = new Set();
  }

  _handleLiveGameData(data) {
    const now = Date.now();
    const gameTime = Number(data.gameData?.gameTime || 0);
    const rawPlayers = Array.isArray(data.allPlayers) ? data.allPlayers : [];
    const rosterSig = rawPlayers
      .map((p) => `${p.team || ''}:${p.championName || ''}:${p.summonerName || ''}`)
      .sort()
      .join('|');
    const isNewMatch = !this.matchInitialized || (rosterSig && this.lastRosterSig && rosterSig !== this.lastRosterSig);
    const isTimeJump = isNewMatch || gameTime < this.lastGameTime - 3 || gameTime > this.lastGameTime + 8;

    if (isNewMatch) {
      this._resetLiveBroadcastState(false);
      this.matchInitialized = true;
      this.lastRosterSig = rosterSig;
    } else if (isTimeJump) {
      // 回放快进或倒退时清空瞬态峰值经济与物品基线（避免快进后经济差异常卡死或成装刷屏），但保留本局已识别的模式
      this._resetLiveBroadcastState(true);
    }
    this.lastGameTime = gameTime;

    const blueRaw = rawPlayers.filter((p) => p.team === 'ORDER');
    const redRaw = rawPlayers.filter((p) => p.team === 'CHAOS');

    const sortByRole = (list) => {
      const copy = [...list];
      copy.sort((a, b) => {
        const ia = ROLE_ORDER.indexOf(String(a.position || '').toUpperCase());
        const ib = ROLE_ORDER.indexOf(String(b.position || '').toUpperCase());
        if (ia === -1 && ib === -1) return 0;
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
      return copy;
    };

    const rawMode = String(data.gameData?.gameMode || 'CLASSIC').toUpperCase();
    const isAramLike = rawMode === 'ARAM' || rawMode === 'KIWI';
    const avgLevel = rawPlayers.length
      ? rawPlayers.reduce((s, p) => s + Number(p.level || 1), 0) / rawPlayers.length
      : 1;

    // 2026 快速模式 (Swiftplay) 专属守护者出门装 (2051/3112/3177/3184)，标准召唤师峡谷绝不会出现
    const SWIFTPLAY_GUARDIAN_ITEMS = new Set([2051, 3112, 3177, 3184]);
    const hasGuardianStarter = !isAramLike && rawPlayers.some((p) =>
      Array.isArray(p.items) && p.items.some((it) => SWIFTPLAY_GUARDIAN_ITEMS.has(Number(it.itemID || 0)))
    );
    const r3dIsSwift = !isAramLike && this._checkLatestR3dLogForMode();
    // 任意时间点快进都能 100% 锁定 Swiftplay：r3dlog 官方 mapskin=Milkshake_Swiftplay、3级开局、守护者出门装、或等级曲线
    const looksLikeSwiftplay =
      !isAramLike &&
      (rawMode === 'SWIFTPLAY' ||
        r3dIsSwift ||
        hasGuardianStarter ||
        (gameTime < 180 && avgLevel >= 2.6) ||
        (gameTime >= 180 && gameTime < 480 && avgLevel >= 3.2 + gameTime / 80));

    if (this.detectedStartGold === null) {
      if (isAramLike || looksLikeSwiftplay) {
        this.detectedStartGold = 1400;
        this.isSwiftplayDetected = !isAramLike;
      } else {
        this.detectedStartGold = 500;
        this.isSwiftplayDetected = false;
      }
    } else if (looksLikeSwiftplay && !this.isSwiftplayDetected) {
      this.detectedStartGold = 1400;
      this.isSwiftplayDetected = true;
    }

    // =====================================================================
    // 场内全生命周期事件归档库 (this.matchEventArchive) + 精确事件账本：
    // 1) 一旦捕获到任何小龙/巢虫/先锋/大龙/推塔/击杀事件即永久归档于本局内存，回放微调进度条绝不丢失已拿龙魂与倒计时；
    // 2) 对照每位选手的 p.scores.kills / assists 自动补齐因「中途进观战」或「回放大幅快进跳过」缺失的人头与助攻赏金！
    // =====================================================================
    const incomingEvents = Array.isArray(data.events?.Events) ? data.events.Events : [];
    this._recordDiagnosticEvents(incomingEvents);
    for (const ev of incomingEvents) {
      if (!ev || !ev.EventName) continue;
      const objKind = this._classifyObjectiveEvent(ev);
      if (objKind === 'dragon') {
        const realTime = Number(ev.EventTime || 0);
        for (const [k, existing] of this.matchEventArchive.entries()) {
          if (
            (String(k).startsWith('synthetic_seek_drake_') || String(k).startsWith('synthetic_terrain_drake_')) &&
            Math.abs(Number(existing.EventTime || 0) - realTime) <= 60
          ) {
            this.matchEventArchive.delete(k);
          }
        }
      }
      const evKey = ev.EventID !== undefined
        ? `id_${ev.EventID}_${ev.EventName}_${Math.round(Number(ev.EventTime || 0) * 10)}`
        : `${ev.EventName}_${Math.round(Number(ev.EventTime || 0) * 10)}_${ev.KillerName || ev.Recipient || ''}`;
      this.matchEventArchive.set(evKey, ev);
    }

    // =====================================================================
    // 元素峡谷地形突变 (mapTerrain: "Default" -> "Ocean"/...) 实时小龙击杀自动捕捉引擎：
    // 解决 2026 Swiftplay / 国服回放拖动进度条后 2999 漏推 DragonKill 事件的顽疾！
    // 一旦检测到 mapTerrain 在连续播放中由默认峡谷突变为元素峡谷，立即在当前秒精确生成已击杀元素龙归档、
    // 点亮顶部计分栏龙魂图标，并同步开启下一条元素龙 5:00 刷新倒计时！
    // =====================================================================
    const liveTerrainElem = !isAramLike
      ? this._normalizeDragonType(data.gameData?.mapTerrain || data.gameData?.terrain)
      : '';

    if (!liveTerrainElem) {
      // 若回放倒退回峡谷地形转化之前，自动清理此前因地形转化或快进生成的合成小龙记录
      for (const k of Array.from(this.matchEventArchive.keys())) {
        if (String(k).startsWith('synthetic_terrain_drake_') || String(k).startsWith('synthetic_seek_drake_')) {
          this.matchEventArchive.delete(k);
        }
      }
    }

    const getArchivedElementalDrakes = () =>
      Array.from(this.matchEventArchive.values()).filter(
        (e) =>
          this._classifyObjectiveEvent(e) === 'dragon' &&
          Number(e.EventTime || 0) <= gameTime + 1 &&
          this._extractEventDragonType(e) !== 'elder'
      );

    const inferDragonTakerInfo = () => {
      const hasSmite = (pl) => {
        const s1 = String(pl.summonerSpells?.summonerSpellOne?.rawDisplayName || '');
        const s2 = String(pl.summonerSpells?.summonerSpellTwo?.rawDisplayName || '');
        return /smite/i.test(s1) || /smite/i.test(s2) || String(pl.position || '').toUpperCase() === 'JUNGLE';
      };
      const blueJgl = blueRaw.find(hasSmite);
      const redJgl = redRaw.find(hasSmite);
      let blueScore = 0;
      if (blueJgl && !blueJgl.isDead && redJgl && redJgl.isDead) blueScore += 4;
      else if (redJgl && !redJgl.isDead && blueJgl && blueJgl.isDead) blueScore -= 4;

      const blueNames = new Set(blueRaw.flatMap((p) => [p.summonerName, p.riotIdGameName, p.riotId].filter(Boolean)));
      let recentBlueK = 0;
      let recentRedK = 0;
      for (const e of this.matchEventArchive.values()) {
        if (e.EventName !== 'ChampionKill') continue;
        const dt = gameTime - Number(e.EventTime || 0);
        if (dt >= -1 && dt <= 25) {
          const kn = String(e.KillerName || '');
          const knShort = kn.split('#')[0];
          if (blueNames.has(kn) || blueNames.has(knShort)) recentBlueK++;
          else if (kn) recentRedK++;
        }
      }
      blueScore += (recentBlueK - recentRedK) * 2.5;

      const blueAlive = blueRaw.filter((p) => !p.isDead).length;
      const redAlive = redRaw.filter((p) => !p.isDead).length;
      blueScore += (blueAlive - redAlive) * 1.5;

      if (blueScore === 0) {
        const bk = blueRaw.reduce((s, p) => s + Number(p.scores?.kills || 0), 0);
        const rk = redRaw.reduce((s, p) => s + Number(p.scores?.kills || 0), 0);
        blueScore = bk >= rk ? 1 : -1;
      }
      const side = blueScore >= 0 ? 'blue' : 'red';
      const preferredJgl = side === 'blue' ? blueJgl : redJgl;
      const killerName = preferredJgl && !preferredJgl.isDead
        ? (preferredJgl.summonerName || preferredJgl.riotIdGameName || '')
        : (side === 'blue' ? 'T100_Order' : 'T200_Chaos');
      return { side, killerName };
    };

    const pickPreRiftDragonType = (excludedSet) => {
      if (this.manualDragonOverride && !excludedSet.has(this.manualDragonOverride)) {
        return this.manualDragonOverride;
      }
      const order = ['infernal', 'ocean', 'mountain', 'hextech', 'cloud', 'chemtech'];
      return order.find((t) => !excludedSet.has(t)) || 'infernal';
    };

    if (!isAramLike && liveTerrainElem && gameTime >= 295) {
      const archivedDrakes = getArchivedElementalDrakes();
      const requiredPreRift = this.isSwiftplayDetected ? 1 : 2;
      const justTransformedLive = !isTimeJump && this.prevRawTerrainSeen && !this.prevTerrainElem;

      if (justTransformedLive) {
        const hasNearDrake = archivedDrakes.some((e) => Math.abs(Number(e.EventTime || 0) - gameTime) <= 15);
        if (!hasNearDrake) {
          const used = new Set([liveTerrainElem, ...archivedDrakes.map((e) => this._extractEventDragonType(e)).filter(Boolean)]);
          const taker = inferDragonTakerInfo();
          // 标准 5v5 若第 1 条小龙也被漏推，先补齐第 1 条历史龙
          if (!this.isSwiftplayDetected && archivedDrakes.length === 0 && gameTime >= 560) {
            const firstType = pickPreRiftDragonType(used);
            used.add(firstType);
            const firstTime = Math.max(310, Math.round(gameTime - 320));
            const firstKey = `synthetic_seek_drake_1`;
            this.matchEventArchive.set(firstKey, {
              EventID: firstKey,
              EventName: 'DragonKill',
              EventTime: firstTime,
              DragonType: firstType,
              TeamSide: taker.side,
              KillerName: taker.killerName,
              Stolen: 'False'
            });
          }
          const slainType = pickPreRiftDragonType(used);
          const synKey = `synthetic_terrain_drake_${Math.round(gameTime)}`;
          this.matchEventArchive.set(synKey, {
            EventID: synKey,
            EventName: 'DragonKill',
            EventTime: gameTime,
            DragonType: slainType,
            TeamSide: taker.side,
            KillerName: taker.killerName,
            Stolen: 'False'
          });
        }
      } else if (archivedDrakes.length < requiredPreRift) {
        // 直接拖动回放进度条跳到地形已转化之后的时间点：自动补齐已拿元素龙至顶栏计分牌
        const missing = requiredPreRift - archivedDrakes.length;
        const used = new Set([liveTerrainElem, ...archivedDrakes.map((e) => this._extractEventDragonType(e)).filter(Boolean)]);
        const taker = inferDragonTakerInfo();
        for (let m = 0; m < missing; m++) {
          const bType = pickPreRiftDragonType(used);
          used.add(bType);
          const estTime = missing === 2 && m === 0
            ? Math.max(310, Math.min(gameTime - 315, 360))
            : Math.max(310, Math.min(gameTime - 15, this.isSwiftplayDetected ? 375 : 680));
          const seekKey = `synthetic_seek_drake_${m + 1}`;
          this.matchEventArchive.set(seekKey, {
            EventID: seekKey,
            EventName: 'DragonKill',
            EventTime: estTime,
            DragonType: bType,
            TeamSide: taker.side,
            KillerName: taker.killerName,
            Stolen: 'False'
          });
        }
      }
    }
    this.prevTerrainElem = liveTerrainElem;
    this.prevRawTerrainSeen = true;

    const rawEventsForGold = Array.from(this.matchEventArchive.values())
      .filter((ev) => Number(ev.EventTime || 0) <= gameTime + 0.5)
      .sort((a, b) => Number(a.EventTime || 0) - Number(b.EventTime || 0));

    const nameToCanonical = new Map();
    const blueCanonSet = new Set();
    const redCanonSet = new Set();

    const registerCanon = (list, side) => {
      list.forEach((pl, i) => {
        const canon = `${side}:${i}`;
        if (side === 'blue') blueCanonSet.add(canon);
        else redCanonSet.add(canon);
        const ch = this.ddragon.resolveChampion(pl.championName, pl.rawChampionName);
        const aliases = [
          pl.summonerName,
          pl.riotIdGameName,
          pl.riotId,
          pl.championName,
          pl.rawChampionName,
          ch?.id,
          ch?.name,
          ch?.title
        ].filter(Boolean);
        for (const nm of aliases) {
          nameToCanonical.set(String(nm), canon);
          const shortNm = String(nm).split('#')[0];
          if (shortNm) nameToCanonical.set(shortNm, canon);
        }
      });
    };
    const blueSortedPre = sortByRole(blueRaw).slice(0, 5);
    const redSortedPre = sortByRole(redRaw).slice(0, 5);
    registerCanon(blueSortedPre, 'blue');
    registerCanon(redSortedPre, 'red');

    const resolveCanon = (nm) => {
      if (!nm) return '';
      const s = String(nm);
      return nameToCanonical.get(s) || nameToCanonical.get(s.split('#')[0]) || '';
    };

    const DEATH_STREAK_BASE = [300, 274, 220, 176, 140, 112];
    const KILL_STREAK_SHUTDOWN = [0, 0, 150, 300, 400, 500, 600, 700];
    const killStreakMap = new Map();
    const deathStreakMap = new Map();
    const ledgerGold = new Map();
    const ledgerKillsCount = new Map();
    const ledgerAssistsCount = new Map();
    const addGold = (canon, amount) => {
      if (!canon || !amount) return;
      ledgerGold.set(canon, (ledgerGold.get(canon) || 0) + amount);
    };
    const addTeamGold = (isBlue, perPlayerGold) => {
      const targetSet = isBlue ? blueCanonSet : redCanonSet;
      for (const c of targetSet) addGold(c, perPlayerGold);
    };

    let preBlueTowers = 0;
    let preRedTowers = 0;
    let preBlueBarons = 0;
    let preRedBarons = 0;

    for (const ev of rawEventsForGold) {
      const en = ev.EventName;
      if (en === 'FirstBlood' && ev.Recipient) {
        addGold(resolveCanon(ev.Recipient), 100);
      } else if (en === 'FirstBrick' && ev.KillerName) {
        const kCanon = resolveCanon(ev.KillerName);
        if (kCanon) {
          addGold(kCanon, 150);
          addTeamGold(blueCanonSet.has(kCanon), 30);
        }
      } else if (en === 'ChampionKill') {
        const kCanon = resolveCanon(ev.KillerName);
        const vCanon = resolveCanon(ev.VictimName);
        const vDeaths = deathStreakMap.get(vCanon) || 0;
        const vKills = killStreakMap.get(vCanon) || 0;

        const baseKill = DEATH_STREAK_BASE[Math.min(vDeaths, DEATH_STREAK_BASE.length - 1)];
        const shutdown = KILL_STREAK_SHUTDOWN[Math.min(vKills, KILL_STREAK_SHUTDOWN.length - 1)];
        // Swiftplay 击杀会触发「小兵狂热」推进镀层，而 2999 不报镀层事件，因此在 Swiftplay 计入人头带动的镀层增量
        const swiftPlatePushBonus = this.isSwiftplayDetected ? 180 : 0;
        const totalKillerGold = Math.round(baseKill + shutdown + swiftPlatePushBonus);

        if (kCanon) {
          addGold(kCanon, totalKillerGold);
          ledgerKillsCount.set(kCanon, (ledgerKillsCount.get(kCanon) || 0) + 1);
          killStreakMap.set(kCanon, (killStreakMap.get(kCanon) || 0) + 1);
          deathStreakMap.set(kCanon, 0);
        }
        if (vCanon) {
          deathStreakMap.set(vCanon, vDeaths + 1);
          killStreakMap.set(vCanon, 0);
        }

        const assisters = (Array.isArray(ev.Assisters) ? ev.Assisters : [])
          .map((a) => resolveCanon(a))
          .filter((c) => c && c !== kCanon);
        if (assisters.length > 0) {
          const assistPool = Math.round(baseKill * (this.isSwiftplayDetected ? 0.65 : 0.5));
          const eachAssist = Math.round(assistPool / assisters.length);
          for (const aCanon of assisters) {
            addGold(aCanon, eachAssist);
            ledgerAssistsCount.set(aCanon, (ledgerAssistsCount.get(aCanon) || 0) + 1);
          }
        }
      } else if (en === 'TurretKilled') {
        const ts = String(ev.TurretKilled || '');
        const kCanon = resolveCanon(ev.KillerName);
        const takerBlue = ts.includes('T200') ? true : ts.includes('T100') ? false : blueCanonSet.has(kCanon);
        if (takerBlue) preBlueTowers++;
        else preRedTowers++;
        const isInner = ts.includes('_L0_P2') || ts.includes('_L1_P2') || ts.includes('_L2_P2') || ts.includes('_C_02') || ts.includes('_C_05');
        const localGold = isInner ? 450 : 250;
        addTeamGold(takerBlue, this.isSwiftplayDetected ? 90 : 50);
        if (kCanon) addGold(kCanon, localGold);
        else addTeamGold(takerBlue, Math.round(localGold / 5));
      } else if (en === 'InhibKilled') {
        const kCanon = resolveCanon(ev.KillerName);
        if (kCanon) addGold(kCanon, 50);
      } else if (this._classifyObjectiveEvent(ev) === 'baron') {
        const kCanon = resolveCanon(ev.KillerName) || resolveCanon(ev.Assisters?.[0]);
        const takerBlue = ev.TeamSide ? ev.TeamSide === 'blue' : blueCanonSet.has(kCanon);
        if (takerBlue) preBlueBarons++;
        else preRedBarons++;
        addTeamGold(takerBlue, 300);
        if (kCanon) addGold(kCanon, 25);
      } else if (this._classifyObjectiveEvent(ev) === 'herald') {
        const kCanon = resolveCanon(ev.KillerName) || resolveCanon(ev.Assisters?.[0]);
        if (kCanon) addGold(kCanon, 200);
      } else if (this._classifyObjectiveEvent(ev) === 'grub') {
        const kCanon = resolveCanon(ev.KillerName) || resolveCanon(ev.Assisters?.[0]);
        if (kCanon) addGold(kCanon, 20);
      } else if (this._classifyObjectiveEvent(ev) === 'dragon') {
        const kCanon = resolveCanon(ev.KillerName) || resolveCanon(ev.Assisters?.[0]);
        const isEld = this._extractEventDragonType(ev) === 'elder';
        if (kCanon) addGold(kCanon, isEld ? 100 : (this.isSwiftplayDetected ? 120 : 25));
      }
    }

    // 排除免费赠送道具（饰品、启迪免费鞋 2422、免费饼干 2010），避免虚高装备总价
    const FREE_ITEM_IDS = new Set([2010, 2422, 3340, 3363, 3364, 3513]);

    const mapPlayer = (p, idx, side) => {
      const champ = this.ddragon.resolveChampion(p.championName, p.rawChampionName);
      const itemsRaw = Array.isArray(p.items) ? p.items : [];
      let itemGold = 0;
      const slots = [0, 0, 0, 0, 0, 0, 0];
      const counts = [0, 0, 0, 0, 0, 0, 0];
      const rawItemInfo = new Map();
      for (const it of itemsRaw) {
        const slotIdx = Number(it.slot);
        const id = Number(it.itemID || 0);
        const count = Math.max(1, Number(it.count || 1));
        if (slotIdx >= 0 && slotIdx <= 6) {
          slots[slotIdx] = id;
          counts[slotIdx] = count;
        }
        if (id > 0) {
          rawItemInfo.set(id, { displayName: it.displayName || '', price: Number(it.price || 0) });
        }
        if (id > 0 && slotIdx < 6 && !FREE_ITEM_IDS.has(id)) {
          itemGold += this.ddragon.getItemGold(id, it.price || 0) * count;
        }
      }

      const kills = Number(p.scores?.kills || 0);
      const deaths = Number(p.scores?.deaths || 0);
      const assists = Number(p.scores?.assists || 0);
      const cs = Number(p.scores?.creepScore || 0);
      const wardScore = Math.round(Number(p.scores?.wardScore || 0));

      const sp1 = this.ddragon.resolveSpell(
        p.summonerSpells?.summonerSpellOne?.displayName,
        p.summonerSpells?.summonerSpellOne?.rawDisplayName
      );
      const sp2 = this.ddragon.resolveSpell(
        p.summonerSpells?.summonerSpellTwo?.displayName,
        p.summonerSpells?.summonerSpellTwo?.rawDisplayName
      );

      // 精准 2026 经济推算引擎：事件精准赏金账本 + 分路兵线/野怪单价曲线 + 兵线交汇后被动经济
      const isJungle = idx === 1 || sp1.id === 'SummonerSmite' || sp2.id === 'SummonerSmite';
      const hasSupportItem = slots.some((id) => id >= 3865 && id <= 3877);
      const isSupport = !isAramLike && (idx === 4 || hasSupportItem);
      const canonKey = `${side}:${idx}`;

      let passiveGold = 0;
      let csRate = 20.0;

      if (isAramLike) {
        passiveGold = Math.max(0, gameTime - 45) * 5.5;
        csRate = 18;
      } else if (this.isSwiftplayDetected) {
        // 2026 快速模式 Swiftplay 实测分段曲线（对照 01:08 7.1k / 03:12 12.0k / 06:34 25.6k vs 19.5k / 12:14 50.5k vs 42.1k 精确拟合）：
        // 无论标准还是快速模式，00:30 出兵、01:05 (65s) 兵线交汇起才开始跳被动经济！6:40 后进入中期加速跳钱
        const tEarly = Math.max(0, Math.min(gameTime, 400) - 65);
        const tMid = Math.max(0, gameTime - 400);
        passiveGold = tEarly * 3.3 + tMid * 7.8;
        csRate = isJungle ? 27 : 26;
      } else {
        // 2026 S16 标准 5v5 召唤师峡谷：00:30 出兵、01:05 (65s) 兵线交汇起 2.04G/秒被动经济
        passiveGold = Math.max(0, gameTime - 65) * 2.04;
        const minuteRatio = Math.min(1, Math.max(0, (gameTime - 120) / 780));
        csRate = isJungle ? 23.5 : (19.5 + minuteRatio * 1.7);
      }

      // 辅助任务装 (世界地图集 3865 -> 800G 封顶，01:05 兵线交汇后开始计入)
      const supportQuestGold = isSupport
        ? Math.min(800, Math.max(0, gameTime - 65) * (this.isSwiftplayDetected ? 2.2 : 1.45))
        : 0;
      const teamTowers = side === 'blue' ? preBlueTowers : preRedTowers;

      // 精确账本赏金 + 自动补齐因回放快进跳过或中途进场未收到 ChampionKill 事件的缺失人头与助攻！
      const seenK = ledgerKillsCount.get(canonKey) || 0;
      const seenA = ledgerAssistsCount.get(canonKey) || 0;
      const missingK = Math.max(0, kills - seenK);
      const missingA = Math.max(0, assists - seenA);
      const fallbackPerKill = this.isSwiftplayDetected ? 500 : 295;
      const fallbackPerAssist = this.isSwiftplayDetected ? 175 : 95;
      const combatAndObjGold =
        (ledgerGold.get(canonKey) || 0) +
        missingK * fallbackPerKill +
        missingA * fallbackPerAssist;

      const earnedEstimate = Math.round(
        this.detectedStartGold +
          passiveGold +
          cs * csRate +
          combatAndObjGold +
          supportQuestGold
      );

      const displayName = p.riotIdGameName || p.summonerName || `Player ${idx + 1}`;
      const pKey = `${side}:${idx}:${displayName}`;
      const activeName = data.activePlayer?.riotIdGameName || data.activePlayer?.summonerName || '';
      const isSelfActivePlayer =
        Boolean(activeName) &&
        (activeName === displayName || activeName === p.summonerName || activeName === p.riotIdGameName) &&
        data.activePlayer?.currentGold !== undefined &&
        Number(data.activePlayer?.currentGold) > 0;

      // 若是第一视角本人，2999 提供精确到个位数的兜里现金 currentGold，直接用 (装备总价 + 现金) 零误差！
      const rawTotalGold = isSelfActivePlayer
        ? Math.max(itemGold + Math.round(Number(data.activePlayer.currentGold || 0)), this.detectedStartGold)
        : Math.max(itemGold, earnedEstimate);
      const prevPeak = isTimeJump ? 0 : (this.playerPeakGold.get(pKey) || 0);
      // 允许当原生顶栏闭环校准生效时直接跟随真实值，否则保持单调不倒退
      const hasFreshNativeOcr = this.nativeScreenGold && (now - this.nativeScreenGold.receivedAt <= 6000);
      const estimatedTotalGold = (hasFreshNativeOcr || isSelfActivePlayer)
        ? rawTotalGold
        : Math.max(prevPeak, rawTotalGold);
      this.playerPeakGold.set(pKey, estimatedTotalGold);

      // 提取每位选手的实时基石符文 + 主副符文系，并通过 buildSixRunes 为全部 10 人（含人机）补齐统一 6 枚官图符文
      const rKeystone = this.ddragon.resolveRune(
        p.runes?.keystone?.id || p.runes?.keystone?.displayName,
        p.runes?.keystone?.rawDisplayName
      );
      const rPrimary = this.ddragon.resolveRune(
        p.runes?.primaryRuneTree?.id || p.runes?.primaryRuneTree?.displayName,
        p.runes?.primaryRuneTree?.rawDisplayName
      );
      const rSecondary = this.ddragon.resolveRune(
        p.runes?.secondaryRuneTree?.id || p.runes?.secondaryRuneTree?.displayName,
        p.runes?.secondaryRuneTree?.rawDisplayName
      );

      let exactSix = [];
      if (
        activeName &&
        (activeName === displayName || activeName === p.summonerName || activeName === p.riotIdGameName) &&
        Array.isArray(data.activePlayer?.fullRunes?.generalRunes)
      ) {
        exactSix = data.activePlayer.fullRunes.generalRunes
          .slice(0, 6)
          .map((gr) => this.ddragon.resolveRune(gr?.id || gr?.displayName, gr?.rawDisplayName))
          .filter((r) => r && r.icon);
      }
      const allSix = this.ddragon.buildSixRunes(rKeystone, rPrimary, rSecondary, exactSix);

      // 2026 S16 五大分路任务真实点数与奖励槽计算 (TOP 1200pt / JGL 35 Treats / MID 1350pt / BOT 1350pt / SUP 800G)
      const displaySlots = slots.slice(0, 6);
      const displayCounts = counts.slice(0, 6);
      const roleBoundRaw = itemsRaw.find((it) => Number(it.slot) >= 7 && Number(it.itemID || 0) > 0);
      const rawSpellStr = `${p.summonerSpells?.summonerSpellOne?.rawDisplayName || ''} ${p.summonerSpells?.summonerSpellTwo?.rawDisplayName || ''}`.toLowerCase();
      const questStartSec = this.isSwiftplayDetected ? 35 : 65;
      const activeQuestMin = Math.max(0, (gameTime - questStartSec) / 60);
      const swiftQuestMult = this.isSwiftplayDetected ? 1.45 : 1.0;

      let roleQuest = { kind: ROLE_SHORT[idx].toLowerCase(), done: false, progress: 0, rewardType: 'none', rewardId: '', rewardCount: 0, label: '' };

      if (!isAramLike) {
        if (idx === 0) {
          // TOP 上单任务 (1200点)：完成奖励「强化传送 (V键额外槽/护盾)」+ 600XP + 等级上限提至 20
          const topPts = (activeQuestMin * 72 + cs * 5.2 + (kills + assists) * 85 + teamTowers * 55) * swiftQuestMult;
          const topProg = Math.min(100, Math.round((topPts / 1200) * 100));
          const topDone = rawSpellStr.includes('unleashed') || Number(p.level || 1) >= 19 || Boolean(roleBoundRaw) || topProg >= 100;
          roleQuest = {
            kind: 'top',
            done: topDone,
            progress: topDone ? 100 : topProg,
            rewardType: 'spell',
            rewardId: 'SummonerTeleport',
            rewardCount: 0,
            label: topDone ? '强化TP' : '上单任务'
          };
        } else if (idx === 1) {
          // JGL 打野任务 (35层宠物零食)：打野宠物蛋 (1101~1107) 孵化消失即完成，解锁 1200 终极惩戒
          const activeEgg = displaySlots.find((id) => JUNGLE_EGG_IDS.has(id)) || 0;
          const jglDone = (gameTime >= 240 && activeEgg === 0) || cs >= 85;
          const jglProg = jglDone ? 100 : Math.min(95, Math.round((cs / 80) * 100));
          roleQuest = {
            kind: 'jgl',
            done: jglDone,
            progress: jglProg,
            rewardType: jglDone ? 'spell' : (activeEgg ? 'item' : 'spell'),
            rewardId: jglDone ? 'SummonerSmite' : (activeEgg || 'SummonerSmite'),
            rewardCount: 0,
            label: jglDone ? '1200' : '打野蛋'
          };
        } else if (idx === 2) {
          // MID 中单任务 (1350点)：完成奖励免费升级「三级鞋」(3168 / 3170~3176)
          const t3Boot = displaySlots.find((id) => TIER3_BOOTS_IDS.has(id)) || (roleBoundRaw && TIER3_BOOTS_IDS.has(Number(roleBoundRaw.itemID)) ? Number(roleBoundRaw.itemID) : 0);
          const anyBoot = displaySlots.find((id) => ALL_BOOTS_IDS.has(id)) || 0;
          const midPts = (activeQuestMin * 76 + cs * 5.0 + (kills + assists) * 90 + teamTowers * 50) * swiftQuestMult;
          const midProg = t3Boot ? 100 : Math.min(96, Math.round((midPts / 1350) * 100));
          const midDone = Boolean(t3Boot) || (gameTime >= 720 && midPts >= 1350);
          roleQuest = {
            kind: 'mid',
            done: midDone,
            progress: midDone ? 100 : midProg,
            rewardType: (t3Boot || anyBoot) ? 'item' : 'none',
            rewardId: t3Boot || anyBoot || 0,
            rewardCount: 0,
            label: midDone ? '三级鞋' : '中单任务'
          };
        } else if (idx === 3) {
          // BOT/ADC 下路任务 (1350点)：完成后解锁「专属第 7 鞋子装备栏」+ 一次性金币与补刀金币加成
          const roleBoundBoot = roleBoundRaw && ALL_BOOTS_IDS.has(Number(roleBoundRaw.itemID)) ? Number(roleBoundRaw.itemID) : 0;
          const bootSlotIdx = displaySlots.findIndex((id) => ALL_BOOTS_IDS.has(id));
          const invBoot = bootSlotIdx >= 0 ? displaySlots[bootSlotIdx] : 0;
          const adcPts = (activeQuestMin * 74 + cs * 5.5 + (kills + assists) * 90 + teamTowers * 55) * swiftQuestMult;
          const adcProg = Math.min(100, Math.round((adcPts / 1350) * 100));
          const adcDone = Boolean(roleBoundBoot) || adcPts >= 1350;
          if (adcDone && !roleBoundBoot && bootSlotIdx >= 0) {
            displaySlots[bootSlotIdx] = 0;
            displayCounts[bootSlotIdx] = 0;
          }
          const finalBoot = roleBoundBoot || invBoot;
          roleQuest = {
            kind: 'bot',
            done: adcDone,
            progress: adcDone ? 100 : adcProg,
            rewardType: finalBoot ? 'item' : 'none',
            rewardId: finalBoot || 0,
            rewardCount: 0,
            label: adcDone ? '专属鞋槽' : '下路任务'
          };
        } else if (idx === 4) {
          // SUP 辅助任务 (800G 世界地图集)：升级至终极形态 (3869~3877) + 专属真眼 (2055) 折扣槽
          const supFinal = displaySlots.find((id) => SUPPORT_FINAL_IDS.has(id)) || 0;
          const supTier = displaySlots.find((id) => SUPPORT_ALL_IDS.has(id)) || 0;
          const wardSlotIdx = displaySlots.findIndex((id) => id === 2055);
          const wardCount = wardSlotIdx >= 0 ? displayCounts[wardSlotIdx] : 0;
          const supDone = Boolean(supFinal) || Boolean(roleBoundRaw);
          const supProg = supDone ? 100 : (supTier === 3867 ? 85 : supTier === 3866 ? 50 : Math.min(45, Math.round((supportQuestGold / 800) * 100)));
          if (supDone && wardSlotIdx >= 0) {
            displaySlots[wardSlotIdx] = 0;
            displayCounts[wardSlotIdx] = 0;
          }
          roleQuest = {
            kind: 'sup',
            done: supDone,
            progress: supProg,
            rewardType: 'item',
            rewardId: supDone ? 2055 : (supTier || 3865),
            rewardCount: supDone ? wardCount : 0,
            label: supDone ? '真眼槽' : '辅助任务'
          };
        }
      }

      const champId = champ ? champ.id : 'Aatrox';

      // 实时检测成装更新（首次挂载仅记录基线不刷屏，局内新购入核心成装立刻触发播报 + 格子扫光）
      const currentSix = slots.slice(0, 6).filter((id) => id > 0);
      const prevSet = this.prevPlayerItems.get(pKey);
      if (prevSet) {
        for (const itemId of currentSix) {
          if (!prevSet.has(itemId)) {
            const rawIt = rawItemInfo.get(itemId);
            if (this.ddragon.isMajorCompletedItem(itemId, rawIt?.price || 0)) {
              const meta = this.ddragon.getItemMeta(itemId, rawIt?.displayName || '', rawIt?.price || 0);
              this.itemAlerts.unshift({
                id: `item_${this.feedSeq++}`,
                side,
                roleIdx: idx,
                summonerName: displayName,
                championId: champId,
                itemId,
                itemName: meta ? meta.name : (rawIt?.displayName || `装备 #${itemId}`),
                itemGold: meta ? meta.gold : (rawIt?.price || 0),
                timeText: this._fmtShort(gameTime),
                createdAt: now,
                expiresAt: now + 6200
              });
              this.recentItemFlash[`${side}:${idx}:${itemId}`] = now + 3500;
            }
          }
        }
      }
      this.prevPlayerItems.set(pKey, new Set(currentSix));

      return {
        role: ROLE_SHORT[idx] || 'TOP',
        summonerName: displayName,
        rawNames: [
          p.summonerName,
          p.riotIdGameName,
          p.riotId,
          p.championName,
          p.rawChampionName,
          champ?.id,
          champ?.name,
          champ?.title
        ].filter(Boolean),
        championId: champId,
        championName: champ ? champ.title : (p.championName || ''),
        level: Number(p.level || 1),
        kills,
        deaths,
        assists,
        cs,
        wardScore,
        gold: estimatedTotalGold,
        itemGold,
        items: displaySlots,
        itemCounts: displayCounts,
        trinket: slots[6] || 0,
        spells: [sp1.id, sp2.id],
        runes: {
          keystone: rKeystone || {
            id: Number(p.runes?.keystone?.id || 8010),
            name: p.runes?.keystone?.displayName || '基石符文',
            icon: 'perk-images/Styles/Precision/Conqueror/Conqueror.png'
          },
          primaryTree: rPrimary || {
            id: Number(p.runes?.primaryRuneTree?.id || 8000),
            name: p.runes?.primaryRuneTree?.displayName || '精密',
            icon: 'perk-images/Styles/7201_Precision.png'
          },
          secondaryTree: rSecondary || {
            id: Number(p.runes?.secondaryRuneTree?.id || 8400),
            name: p.runes?.secondaryRuneTree?.displayName || '坚决',
            icon: 'perk-images/Styles/7204_Resolve.png'
          },
          allSix
        },
        roleQuest,
        isDead: Boolean(p.isDead),
        respawnTimer: Math.ceil(Number(p.respawnTimer || 0)),
        hpPercent: p.isDead ? 0 : 100,
        mpPercent: p.isDead ? 0 : 85,
        ultReady: Number(p.level || 1) >= 6 && !p.isDead,
        questDone: roleQuest.done,
        questProgress: roleQuest.progress
      };
    };

    const bluePlayers = sortByRole(blueRaw).slice(0, 5).map((p, idx) => mapPlayer(p, idx, 'blue'));
    const redPlayers = sortByRole(redRaw).slice(0, 5).map((p, idx) => mapPlayer(p, idx, 'red'));

    // =====================================================================
    // 游戏内原生顶栏经济实时闭环反馈校准 (Native HUD Real-Time Gold Feedback)：
    // 当观战/回放模式捕捉到原生顶栏经济 (如 25.6k vs 19.5k) 时，自动校验合法性并闭环修正双方经济与分路对位差，
    // 实现与游戏原生经济差 100% 实时对齐；若顶栏暂时遮挡，在 45 秒窗口内延续已学习的补偿偏置不跳变。
    // =====================================================================
    const blueItemsFloor = bluePlayers.reduce((s, p) => s + (p.itemGold || 0), 0);
    const redItemsFloor = redPlayers.reduce((s, p) => s + (p.itemGold || 0), 0);
    const rawBlueEst = bluePlayers.reduce((s, p) => s + p.gold, 0);
    const rawRedEst = redPlayers.reduce((s, p) => s + p.gold, 0);

    if (this.nativeScreenGold && (now - this.nativeScreenGold.receivedAt <= 5500)) {
      const nb = this.nativeScreenGold.blue;
      const nr = this.nativeScreenGold.red;
      // 合法性护栏：识别值不可低于背包真实装备总价的 82%，且不可偏离合理时间上限 2.2 倍
      const maxPlausible = Math.max(16000, gameTime * 165);
      if (
        nb >= blueItemsFloor * 0.82 &&
        nr >= redItemsFloor * 0.82 &&
        nb <= maxPlausible &&
        nr <= maxPlausible
      ) {
        this.calibratedTeamBias = {
          blue: nb - rawBlueEst,
          red: nr - rawRedEst,
          atGameTime: gameTime,
          active: true
        };
      }
    }

    if (
      this.calibratedTeamBias.active &&
      Math.abs(gameTime - this.calibratedTeamBias.atGameTime) <= 45
    ) {
      const targetBlue = Math.max(Math.round(blueItemsFloor * 0.9), rawBlueEst + this.calibratedTeamBias.blue);
      const targetRed = Math.max(Math.round(redItemsFloor * 0.9), rawRedEst + this.calibratedTeamBias.red);
      this._calibrateTeamPlayersToTarget(bluePlayers, targetBlue);
      this._calibrateTeamPlayersToTarget(redPlayers, targetRed);
    }

    // 构建快速选手索引（用于实时击杀/中立资源播报匹配英雄头像与阵营）
    const playerLookup = new Map();
    const indexTeam = (list, side) => {
      for (const pl of list) {
        const entry = { side, summonerName: pl.summonerName, championId: pl.championId, championName: pl.championName };
        playerLookup.set(pl.summonerName, entry);
        for (const rn of pl.rawNames || []) {
          playerLookup.set(rn, entry);
          const shortName = String(rn).split('#')[0];
          if (shortName) playerLookup.set(shortName, entry);
        }
      }
    };
    indexTeam(bluePlayers, 'blue');
    indexTeam(redPlayers, 'red');

    const findPlayer = (name) => {
      if (!name) return null;
      return playerLookup.get(name) || playerLookup.get(String(name).split('#')[0]) || null;
    };

    const blueNameSet = new Set(
      rawPlayers
        .filter((p) => p.team === 'ORDER')
        .flatMap((p) => [p.summonerName, p.riotIdGameName, p.riotId].filter(Boolean))
    );

    const events = rawEventsForGold;
    let blueTowers = 0;
    let redTowers = 0;
    let blueGrubs = 0;
    let redGrubs = 0;
    let blueHeralds = 0;
    let redHeralds = 0;
    let blueBarons = 0;
    let redBarons = 0;
    const blueDragons = [];
    const redDragons = [];

    let lastDragonKillTime = null;
    let lastDragonType = null;
    let lastGrubKillTime = null;
    let lastHeraldKillTime = null;
    let lastBaronKillTime = null;

    const isBlueActor = (actorName) => {
      if (!actorName) return true;
      const hit = findPlayer(actorName);
      if (hit) return hit.side === 'blue';
      if (blueNameSet.has(actorName)) return true;
      if (String(actorName).includes('T100') || String(actorName).includes('Order')) return true;
      if (String(actorName).includes('T200') || String(actorName).includes('Chaos')) return false;
      return false;
    };

    const blueGoldTotal = bluePlayers.reduce((s, p) => s + p.gold, 0);
    const redGoldTotal = redPlayers.reduce((s, p) => s + p.gold, 0);
    const blueKillsTotal = bluePlayers.reduce((s, p) => s + p.kills, 0);
    const redKillsTotal = redPlayers.reduce((s, p) => s + p.kills, 0);

    // 若本次是中途挂载或快进/倒退跳转，过滤历史旧事件避免开屏刷屏
    const isFreshEvent = (ev) => {
      const evId = ev.EventID !== undefined ? `ev_${ev.EventID}` : `${ev.EventName}_${ev.EventTime}`;
      if (this.seenEventIds.has(evId)) return false;
      this.seenEventIds.add(evId);
      const evTime = Number(ev.EventTime || 0);
      if (isTimeJump && gameTime - evTime > 12) return false;
      return true;
    };

    for (const ev of events) {
      const evName = ev.EventName;
      const objKind = this._classifyObjectiveEvent(ev);
      const evTime = Number(ev.EventTime || 0);
      const blueSide = ev.TeamSide
        ? ev.TeamSide === 'blue'
        : isBlueActor(ev.KillerName || ev.Recipient || ev.AcingTeam || ev.Assisters?.[0]);
      const sideStr = blueSide ? 'blue' : 'red';
      const killerInfo = findPlayer(ev.KillerName || ev.Recipient);
      const cleanKillerFallback = /^T[12]00_/i.test(String(ev.KillerName || ''))
        ? (blueSide ? '蓝方控龙' : '红方控龙')
        : (ev.KillerName || '');
      const victimInfo = findPlayer(ev.VictimName);
      const fresh = isFreshEvent(ev);

      if (evName === 'FirstBlood') {
        this.firstBloodHappened = true;
        if (fresh) {
          // 给最近一条匹配的击杀贴上 FIRST BLOOD 标记
          const match = this.liveFeed.find((f) => f.kind === 'kill' && Math.abs(f.evTime - evTime) <= 2);
          if (match) {
            match.isFirstBlood = true;
          }
        }
      } else if (evName === 'ChampionKill') {
        this.firstBloodHappened = true;
        if (fresh) {
          const assisters = (Array.isArray(ev.Assisters) ? ev.Assisters : [])
            .map((a) => findPlayer(a))
            .filter(Boolean)
            .slice(0, 4)
            .map((a) => ({ name: a.summonerName, champ: a.championId }));

          this.liveFeed.unshift({
            id: `feed_${this.feedSeq++}`,
            kind: 'kill',
            evTime,
            side: killerInfo ? killerInfo.side : sideStr,
            killerName: killerInfo ? killerInfo.summonerName : (ev.KillerName || '防御塔/小兵'),
            killerChamp: killerInfo ? killerInfo.championId : '',
            victimName: victimInfo ? victimInfo.summonerName : (ev.VictimName || ''),
            victimChamp: victimInfo ? victimInfo.championId : '',
            assisters,
            isFirstBlood: false,
            multikill: 0,
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 6800
          });
        }
      } else if (evName === 'Multikill') {
        const streak = Number(ev.KillStreak || 0);
        if (fresh && streak >= 2) {
          const match = this.liveFeed.find(
            (f) => f.kind === 'kill' && f.killerName === (killerInfo ? killerInfo.summonerName : ev.KillerName) && Math.abs(f.evTime - evTime) <= 3
          );
          if (match) {
            match.multikill = Math.max(match.multikill || 0, streak);
            match.expiresAt = now + 7500;
          }
        }
      } else if (evName === 'Ace') {
        if (fresh) {
          const acingSide = String(ev.AcingTeam || '').toUpperCase() === 'ORDER' ? 'blue' : 'red';
          this.liveFeed.unshift({
            id: `feed_${this.feedSeq++}`,
            kind: 'ace',
            evTime,
            side: acingSide,
            title: '团灭 · ACE',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 6200
          });
        }
      } else if (evName === 'TurretKilled') {
        const turretStr = String(ev.TurretKilled || '');
        let takerBlue = blueSide;
        if (turretStr.includes('T200')) takerBlue = true;
        else if (turretStr.includes('T100')) takerBlue = false;
        if (takerBlue) blueTowers++;
        else redTowers++;

        if (fresh) {
          this.liveFeed.unshift({
            id: `feed_${this.feedSeq++}`,
            kind: 'turret',
            evTime,
            side: takerBlue ? 'blue' : 'red',
            killerName: killerInfo ? killerInfo.summonerName : (takerBlue ? '蓝方推塔' : '红方推塔'),
            killerChamp: killerInfo ? killerInfo.championId : '',
            label: '摧毁防御塔',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 6000
          });
        }
      } else if (evName === 'InhibKilled') {
        const inhibStr = String(ev.InhibKilled || '');
        let takerBlue = blueSide;
        if (inhibStr.includes('T200')) takerBlue = true;
        else if (inhibStr.includes('T100')) takerBlue = false;
        if (fresh) {
          this.liveFeed.unshift({
            id: `feed_${this.feedSeq++}`,
            kind: 'inhib',
            evTime,
            side: takerBlue ? 'blue' : 'red',
            killerName: killerInfo ? killerInfo.summonerName : '',
            killerChamp: killerInfo ? killerInfo.championId : '',
            label: '摧毁水晶',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 6500
          });
        }
      } else if (objKind === 'dragon') {
        const dType = this._extractEventDragonType(ev) || 'infernal';
        const stolen = String(ev.Stolen || '').toLowerCase() === 'true';
        lastDragonKillTime = evTime;
        lastDragonType = dType;
        if (dType === 'elder') {
          this.elderSnapshot = { side: sideStr, killTime: evTime };
        } else {
          (blueSide ? blueDragons : redDragons).push(dType);
        }
        if (fresh) {
          const objItem = {
            id: `feed_${this.feedSeq++}`,
            kind: 'objective',
            objCategory: 'dragon',
            objType: dType,
            stolen,
            evTime,
            side: sideStr,
            killerName: killerInfo ? killerInfo.summonerName : cleanKillerFallback,
            killerChamp: killerInfo ? killerInfo.championId : '',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 7200
          };
          this.liveFeed.unshift(objItem);
          this.activeObjectiveBanner = { ...objItem, expiresAt: now + 5800 };
        }
      } else if (objKind === 'grub') {
        const stolen = String(ev.Stolen || '').toLowerCase() === 'true';
        lastGrubKillTime = evTime;
        if (blueSide) blueGrubs++;
        else redGrubs++;
        if (fresh) {
          const objItem = {
            id: `feed_${this.feedSeq++}`,
            kind: 'objective',
            objCategory: 'void',
            objType: 'voidgrubs',
            stolen,
            evTime,
            side: sideStr,
            killerName: killerInfo ? killerInfo.summonerName : cleanKillerFallback,
            killerChamp: killerInfo ? killerInfo.championId : '',
            countNow: blueSide ? blueGrubs : redGrubs,
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 6500
          };
          this.liveFeed.unshift(objItem);
          this.activeObjectiveBanner = { ...objItem, expiresAt: now + 4800 };
        }
      } else if (objKind === 'herald') {
        const stolen = String(ev.Stolen || '').toLowerCase() === 'true';
        lastHeraldKillTime = evTime;
        if (blueSide) blueHeralds++;
        else redHeralds++;
        if (fresh) {
          const objItem = {
            id: `feed_${this.feedSeq++}`,
            kind: 'objective',
            objCategory: 'void',
            objType: 'herald',
            stolen,
            evTime,
            side: sideStr,
            killerName: killerInfo ? killerInfo.summonerName : cleanKillerFallback,
            killerChamp: killerInfo ? killerInfo.championId : '',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 7200
          };
          this.liveFeed.unshift(objItem);
          this.activeObjectiveBanner = { ...objItem, expiresAt: now + 5800 };
        }
      } else if (objKind === 'baron') {
        const stolen = String(ev.Stolen || '').toLowerCase() === 'true';
        lastBaronKillTime = evTime;
        if (blueSide) blueBarons++;
        else redBarons++;
        if (!this.baronSnapshot || this.baronSnapshot.killTime !== evTime) {
          this.baronSnapshot = {
            side: sideStr,
            killTime: evTime,
            startGoldDiff: blueGoldTotal - redGoldTotal
          };
        }
        if (fresh) {
          const objItem = {
            id: `feed_${this.feedSeq++}`,
            kind: 'objective',
            objCategory: 'void',
            objType: 'baron',
            stolen,
            evTime,
            side: sideStr,
            killerName: killerInfo ? killerInfo.summonerName : cleanKillerFallback,
            killerChamp: killerInfo ? killerInfo.championId : '',
            timeText: this._fmtShort(evTime),
            createdAt: now,
            expiresAt: now + 7600
          };
          this.liveFeed.unshift(objItem);
          this.activeObjectiveBanner = { ...objItem, expiresAt: now + 6200 };
        }
      }
    }

    // 清理过期的实时播报队列与装备扫光
    this.liveFeed = this.liveFeed.filter((x) => x.expiresAt > now).slice(0, 4);
    this.itemAlerts = this.itemAlerts.filter((x) => x.expiresAt > now).slice(0, 3);
    if (this.activeObjectiveBanner && this.activeObjectiveBanner.expiresAt <= now) {
      this.activeObjectiveBanner = null;
    }
    for (const k of Object.keys(this.recentItemFlash)) {
      if (this.recentItemFlash[k] <= now) delete this.recentItemFlash[k];
    }

    // 精确计算大龙 Buff Power Play (180 秒)
    let powerPlay = null;
    if (this.baronSnapshot && gameTime >= this.baronSnapshot.killTime && gameTime - this.baronSnapshot.killTime <= 180) {
      const remain = Math.max(0, Math.ceil(180 - (gameTime - this.baronSnapshot.killTime)));
      const currentDiff = blueGoldTotal - redGoldTotal;
      const swing =
        this.baronSnapshot.side === 'blue'
          ? currentDiff - this.baronSnapshot.startGoldDiff
          : this.baronSnapshot.startGoldDiff - currentDiff;
      powerPlay = {
        active: true,
        side: this.baronSnapshot.side,
        remainingSec: remain,
        goldSwing: swing
      };
    }

    // 精确推算小龙刷新倒计时 & 元素峡谷真实属性切换
    // 严格区分【2026 快速模式 Swiftplay】与【2026 S16 标准 5v5 峡谷】：
    // - Swiftplay：05:00 首龙，最多刷 2 条元素龙，2 龙即龙魂，第 1 条龙死后地形转化，15:00 (900s) 强制刷远古巨龙 (6:00 重生)
    // - 标准 5v5 SR：05:00 首龙 (5:00 重生)，第 2 条龙死后地形转化，4 龙龙魂后刷远古巨龙 (6:00 重生)
    const soulThreshold = this.isSwiftplayDetected ? 2 : 4;
    const soulClaimed = blueDragons.length >= soulThreshold || redDragons.length >= soulThreshold;
    const swiftElderForced = this.isSwiftplayDetected && gameTime >= 900;
    const isElderPhase = soulClaimed || swiftElderForced;
    const totalElementalKills = blueDragons.length + redDragons.length;
    const terrainElement = this._normalizeDragonType(data.gameData?.mapTerrain || data.gameData?.terrain);

    // 若地形真正发生变化，或有新小龙被击杀（地形未转化前下一条必为不同属性），自动清除上一条龙的手动指定
    if (terrainElement && terrainElement !== this.lastDetectedTerrain) {
      this.lastDetectedTerrain = terrainElement;
      this.manualDragonOverride = '';
    }
    if (totalElementalKills !== this.lastDragonKillCount) {
      this.lastDragonKillCount = totalElementalKills;
      if (!terrainElement) this.manualDragonOverride = '';
    }

    // 优先级：1) 远古巨龙阶段 -> 2) 地形转化真实属性 -> 3) 导播手动点选的当前龙魂 -> 4) 通用中性元素龙 (不误报旧龙/假火龙)
    let nextDragonType = 'elemental';
    if (isElderPhase) {
      nextDragonType = 'elder';
    } else if (terrainElement) {
      nextDragonType = terrainElement;
    } else if (this.manualDragonOverride) {
      nextDragonType = this.manualDragonOverride;
    } else if (!this.isSwiftplayDetected && totalElementalKills >= 3 && lastDragonType && lastDragonType !== 'elder') {
      nextDragonType = lastDragonType;
    }

    const dragonRespawnSec = isElderPhase ? 360 : 300;
    let dragonTimerText = 'ALIVE';
    if (gameTime < 300) {
      dragonTimerText = this._fmtShort(300 - gameTime);
    } else if (swiftElderForced && (lastDragonKillTime === null || lastDragonKillTime < 900)) {
      // Swiftplay 到达 15:00 瞬间强制刷新远古巨龙（即使之前 10:00~14:59 刚杀过小龙）
      dragonTimerText = 'ALIVE';
    } else if (lastDragonKillTime !== null && gameTime - lastDragonKillTime < dragonRespawnSec) {
      dragonTimerText = this._fmtShort(dragonRespawnSec - (gameTime - lastDragonKillTime));
    }

    // 精确推算 2026 S16 上半区大龙坑刷新倒计时：
    // - Swiftplay 快速模式：无虚空巢虫、无峡谷先锋！纳什男爵于 12:00 (720s) 直接登场，击杀后 6:00 (360s) 重生
    // - 标准 5v5 SR：08:00 (480s) 虚空巢虫 (3只单波) -> 3只清完或 14:45 (885s) 退场切峡谷先锋 15:00 (900s) -> 先锋击杀或 19:45 (1185s) 切大龙 20:00 (1200s)
    let voidMonsterKind = 'voidgrubs';
    let baronTimerText = 'ALIVE';
    const totalGrubsKilled = blueGrubs + redGrubs;

    if (this.isSwiftplayDetected) {
      voidMonsterKind = 'baron';
      const swiftBaronSpawn = 720; // 12:00
      if (gameTime < swiftBaronSpawn) {
        baronTimerText = this._fmtShort(swiftBaronSpawn - gameTime);
      } else if (lastBaronKillTime !== null && gameTime - lastBaronKillTime < 360) {
        baronTimerText = this._fmtShort(360 - (gameTime - lastBaronKillTime));
      } else {
        baronTimerText = 'ALIVE';
      }
    } else if (gameTime < 885 && totalGrubsKilled < 3) {
      voidMonsterKind = 'voidgrubs';
      baronTimerText = gameTime < 480 ? this._fmtShort(480 - gameTime) : 'ALIVE';
    } else if (gameTime < 1185 && blueHeralds + redHeralds === 0) {
      voidMonsterKind = 'herald';
      baronTimerText = gameTime < 900 ? this._fmtShort(900 - gameTime) : 'ALIVE';
    } else {
      voidMonsterKind = 'baron';
      const firstBaronSpawn = 1200;
      if (gameTime < firstBaronSpawn) {
        baronTimerText = this._fmtShort(firstBaronSpawn - gameTime);
      } else if (lastBaronKillTime !== null && gameTime - lastBaronKillTime < 360) {
        baronTimerText = this._fmtShort(360 - (gameTime - lastBaronKillTime));
      } else {
        baronTimerText = 'ALIVE';
      }
    }

    const detectedMode = isAramLike ? rawMode : 'CLASSIC';

    this.onStatePatch({
      activeScene: 'ob',
      ingame: {
        gameMode: detectedMode,
        gameTime: Math.floor(gameTime),
        riftElement: terrainElement || 'elemental',
        nextDragonType,
        soulThreshold,
        voidMonsterOverride: voidMonsterKind,
        dragonTimer: dragonTimerText,
        baronTimer: baronTimerText,
        powerPlay,
        firstBloodHappened: this.firstBloodHappened,
        liveFeed: [...this.liveFeed],
        itemAlerts: [...this.itemAlerts],
        objectiveBanner: this.activeObjectiveBanner ? { ...this.activeObjectiveBanner } : null,
        recentItemFlash: { ...this.recentItemFlash },
        blueStats: {
          kills: blueKillsTotal,
          gold: blueGoldTotal,
          towers: blueTowers,
          grubs: blueGrubs,
          heralds: blueHeralds,
          barons: blueBarons,
          dragons: blueDragons.slice(0, 4)
        },
        redStats: {
          kills: redKillsTotal,
          gold: redGoldTotal,
          towers: redTowers,
          grubs: redGrubs,
          heralds: redHeralds,
          barons: redBarons,
          dragons: redDragons.slice(0, 4)
        },
        bluePlayers,
        redPlayers
      }
    });
  }

  _normalizeDragonType(raw) {
    const s = String(raw || '').toLowerCase().trim();
    if (!s || s === 'default' || s === 'none' || s === 'elemental') return '';
    if (s.includes('fire') || s.includes('infernal') || s.includes('火') || s.includes('炼狱')) return 'infernal';
    if (s.includes('water') || s.includes('ocean') || s.includes('水') || s.includes('海洋') || s.includes('海蕴')) return 'ocean';
    if (s.includes('air') || s.includes('cloud') || s.includes('风') || s.includes('云端')) return 'cloud';
    if (s.includes('earth') || s.includes('mountain') || s.includes('土') || s.includes('山脉')) return 'mountain';
    if (s.includes('hextech') || s.includes('海克斯') || s.includes('电')) return 'hextech';
    if (s.includes('chemtech') || s.includes('炼金')) return 'chemtech';
    if (s.includes('elder') || s.includes('远古')) return 'elder';
    return '';
  }

  _fmtShort(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }
}

module.exports = { CnLeagueConnector };
