(function () {
  'use strict';

  const DEFAULT_REPO = '';
  const DATA_PATH = 'data/care.enc.json';
  const PUBLIC_REPO_BLOCKLIST = ['parent-care-handbook'];
  const CONFIG_KEY = 'care_device_config_v1';
  const ENC_CACHE_KEY = 'care_enc_cache_v1';

  function isBlockedPublicRepo(repo) {
    const lower = String(repo || '').trim().toLowerCase();
    return PUBLIC_REPO_BLOCKLIST.some((name) => lower === name || lower.endsWith('/' + name));
  }

  function loadDeviceConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      const savedRepo = isBlockedPublicRepo(parsed.githubRepo) ? '' : (parsed.githubRepo || '');
      return {
        passphrase: parsed.passphrase || '',
        provider: parsed.provider || 'gemini',
        apiKey: parsed.apiKey || '',
        sttModel: parsed.sttModel || 'gemini-3.8-flash',
        agentModel: parsed.agentModel || 'gemini-3.8-flash',
        githubToken: parsed.githubToken || '',
        githubRepo: savedRepo,
        author: parsed.author || '여동생'
      };
    } catch {
      return {
        passphrase: '',
        provider: 'gemini',
        apiKey: '',
        sttModel: 'gemini-3.8-flash',
        agentModel: 'gemini-3.8-flash',
        githubToken: '',
        githubRepo: DEFAULT_REPO,
        author: '여동생'
      };
    }
  }

  function saveDeviceConfig(cfg) {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      // ignore
    }
  }

  function clearPassphrase() {
    const cfg = loadDeviceConfig();
    cfg.passphrase = '';
    saveDeviceConfig(cfg);
  }

  function loadLocalEncCache() {
    try {
      const raw = localStorage.getItem(ENC_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveLocalEncCache(encPayload) {
    try {
      localStorage.setItem(ENC_CACHE_KEY, JSON.stringify(encPayload));
    } catch {
      // ignore
    }
  }

  function createEmptyCareData(profile) {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      profile: {
        label: (profile && profile.label) || '어머니',
        ageInfo: (profile && profile.ageInfo) || '60대',
        healthBasics: (profile && profile.healthBasics) || '',
        careContext: (profile && profile.careContext) || ''
      },
      notes: [],
      deletedIds: [],
      workouts: {
        routines: [],
        routinesUpdatedAt: null,
        logs: [],
        deletedLogIds: []
      },
      vitals: {
        bpLogs: [],
        deletedBpIds: [],
        labLogs: [],
        deletedLabIds: []
      },
      synthesis: null
    };
  }

  function mergeWorkouts(localW, remoteW, localIsNewer) {
    const lw = localW || { routines: [], logs: [], deletedLogIds: [] };
    const rw = remoteW || { routines: [], logs: [], deletedLogIds: [] };

    const deletedSet = new Set([
      ...(Array.isArray(lw.deletedLogIds) ? lw.deletedLogIds : []),
      ...(Array.isArray(rw.deletedLogIds) ? rw.deletedLogIds : [])
    ]);

    const logMap = new Map();
    const allLogs = [
      ...(Array.isArray(rw.logs) ? rw.logs : []),
      ...(Array.isArray(lw.logs) ? lw.logs : [])
    ];
    for (const log of allLogs) {
      if (!log || !log.id || deletedSet.has(log.id)) continue;
      const existing = logMap.get(log.id);
      if (!existing) {
        logMap.set(log.id, log);
      } else {
        const exTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
        const inTs = new Date(log.updatedAt || log.createdAt || 0).getTime();
        if (inTs >= exTs) logMap.set(log.id, log);
      }
    }

    const mergedLogs = Array.from(logMap.values()).sort((a, b) => {
      if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    const hasLocalRoutines = Boolean(localW && Array.isArray(localW.routines));
    const hasRemoteRoutines = Boolean(remoteW && Array.isArray(remoteW.routines));
    const localRoutinesTs = lw.routinesUpdatedAt ? new Date(lw.routinesUpdatedAt).getTime() : 0;
    const remoteRoutinesTs = rw.routinesUpdatedAt ? new Date(rw.routinesUpdatedAt).getTime() : 0;

    let routines = [];
    let routinesUpdatedAt = null;
    if (localRoutinesTs || remoteRoutinesTs) {
      if (localRoutinesTs >= remoteRoutinesTs) {
        routines = hasLocalRoutines ? lw.routines : (hasRemoteRoutines ? rw.routines : []);
        routinesUpdatedAt = lw.routinesUpdatedAt || rw.routinesUpdatedAt || null;
      } else {
        routines = hasRemoteRoutines ? rw.routines : (hasLocalRoutines ? lw.routines : []);
        routinesUpdatedAt = rw.routinesUpdatedAt || lw.routinesUpdatedAt || null;
      }
    } else if (hasLocalRoutines && lw.routines.length > 0 && (!hasRemoteRoutines || rw.routines.length === 0)) {
      routines = lw.routines;
    } else if (hasRemoteRoutines && rw.routines.length > 0 && (!hasLocalRoutines || lw.routines.length === 0)) {
      routines = rw.routines;
    } else {
      routines = localIsNewer
        ? (hasLocalRoutines ? lw.routines : (hasRemoteRoutines ? rw.routines : []))
        : (hasRemoteRoutines ? rw.routines : (hasLocalRoutines ? lw.routines : []));
    }

    return {
      routines,
      routinesUpdatedAt,
      logs: mergedLogs,
      deletedLogIds: Array.from(deletedSet)
    };
  }

  function mergeTimestampedList(localList, remoteList, deletedSet) {
    const map = new Map();
    const combined = [
      ...(Array.isArray(remoteList) ? remoteList : []),
      ...(Array.isArray(localList) ? localList : [])
    ];
    for (const item of combined) {
      if (!item || !item.id || deletedSet.has(item.id)) continue;
      const existing = map.get(item.id);
      if (!existing) {
        map.set(item.id, item);
      } else {
        const exTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
        const inTs = new Date(item.updatedAt || item.createdAt || 0).getTime();
        if (inTs >= exTs) map.set(item.id, item);
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '');
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
  }

  function mergeVitals(localV, remoteV) {
    const lv = localV || { bpLogs: [], deletedBpIds: [], labLogs: [], deletedLabIds: [] };
    const rv = remoteV || { bpLogs: [], deletedBpIds: [], labLogs: [], deletedLabIds: [] };

    const deletedBpSet = new Set([
      ...(Array.isArray(lv.deletedBpIds) ? lv.deletedBpIds : []),
      ...(Array.isArray(rv.deletedBpIds) ? rv.deletedBpIds : [])
    ]);
    const deletedLabSet = new Set([
      ...(Array.isArray(lv.deletedLabIds) ? lv.deletedLabIds : []),
      ...(Array.isArray(rv.deletedLabIds) ? rv.deletedLabIds : [])
    ]);

    return {
      bpLogs: mergeTimestampedList(lv.bpLogs, rv.bpLogs, deletedBpSet),
      deletedBpIds: Array.from(deletedBpSet),
      labLogs: mergeTimestampedList(lv.labLogs, rv.labLogs, deletedLabSet),
      deletedLabIds: Array.from(deletedLabSet)
    };
  }

  function mergeCareData(localData, remoteData) {
    if (!remoteData) return localData;
    if (!localData) return remoteData;

    const deletedSet = new Set([
      ...(Array.isArray(localData.deletedIds) ? localData.deletedIds : []),
      ...(Array.isArray(remoteData.deletedIds) ? remoteData.deletedIds : [])
    ]);

    const noteMap = new Map();
    const allNotes = [
      ...(Array.isArray(remoteData.notes) ? remoteData.notes : []),
      ...(Array.isArray(localData.notes) ? localData.notes : [])
    ];

    for (const note of allNotes) {
      if (!note || !note.id || deletedSet.has(note.id)) continue;
      const existing = noteMap.get(note.id);
      if (!existing) {
        noteMap.set(note.id, note);
      } else {
        const existingTs = new Date(existing.updatedAt || existing.createdAt || 0).getTime();
        const incomingTs = new Date(note.updatedAt || note.createdAt || 0).getTime();
        if (incomingTs >= existingTs) {
          noteMap.set(note.id, note);
        }
      }
    }

    const mergedNotes = Array.from(noteMap.values()).sort((a, b) => {
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });

    const localTs = new Date(localData.updatedAt || 0).getTime();
    const remoteTs = new Date(remoteData.updatedAt || 0).getTime();
    const localIsNewer = localTs >= remoteTs;
    const newer = localIsNewer ? localData : remoteData;

    const localSynTs = localData.synthesis ? new Date(localData.synthesis.generatedAt || 0).getTime() : 0;
    const remoteSynTs = remoteData.synthesis ? new Date(remoteData.synthesis.generatedAt || 0).getTime() : 0;
    const latestSynthesis = localSynTs >= remoteSynTs ? localData.synthesis : remoteData.synthesis;

    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      profile: newer.profile || localData.profile || remoteData.profile,
      notes: mergedNotes,
      deletedIds: Array.from(deletedSet),
      workouts: mergeWorkouts(localData.workouts, remoteData.workouts, localIsNewer),
      vitals: mergeVitals(localData.vitals, remoteData.vitals),
      synthesis: latestSynthesis || null
    };
  }

  function decodeGithubBase64(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    const bytes = window.CareCrypto.fromBase64(clean);
    return new TextDecoder().decode(bytes);
  }

  function encodeGithubBase64(str) {
    const bytes = new TextEncoder().encode(str);
    return window.CareCrypto.toBase64(bytes);
  }

  async function fetchRemoteEncrypted(cfg) {
    const repo = (cfg && cfg.githubRepo) || DEFAULT_REPO;
    const token = cfg && cfg.githubToken;

    if (token && repo && !isBlockedPublicRepo(repo)) {
      const url = `https://api.github.com/repos/${repo}/contents/${DATA_PATH}`;
      try {
        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json'
          },
          cache: 'no-store'
        });

        if (res.ok) {
          const json = await res.json();
          const decoded = decodeGithubBase64(json.content);
          const payload = JSON.parse(decoded);
          saveLocalEncCache(payload);
          return {
            exists: true,
            payload,
            sha: json.sha,
            source: 'github-api'
          };
        }

        const cachedOnErr = loadLocalEncCache();
        if (cachedOnErr) {
          return {
            exists: true,
            payload: cachedOnErr,
            sha: null,
            source: 'local-cache',
            remoteWarning: `원격 저장소(${repo}) 접근 실패 (${res.status}) — 로컬 캐시로 열었습니다. 설정에서 비공개 저장소와 GitHub 토큰을 확인해 주세요.`
          };
        }

        if (res.status === 404) {
          return { exists: false, payload: null, sha: null, source: 'github-api', remoteStatus: 404 };
        }
        const errText = await res.text().catch(() => '');
        throw new Error(`GitHub 불러오기 실패 (${res.status}): ${errText.slice(0, 120)}`);
      } catch (err) {
        const cachedOnCatch = loadLocalEncCache();
        if (cachedOnCatch) {
          return {
            exists: true,
            payload: cachedOnCatch,
            sha: null,
            source: 'local-cache',
            remoteWarning: err.message
          };
        }
        throw err;
      }
    }

    const cached = loadLocalEncCache();
    if (cached) {
      return { exists: true, payload: cached, sha: null, source: 'local-cache' };
    }
    return { exists: false, payload: null, sha: null, source: 'none' };
  }

  async function pushEncryptedToGithub(data, passphrase, cfg, attempt = 0) {
    const repo = (cfg && cfg.githubRepo) || DEFAULT_REPO;
    const token = cfg && cfg.githubToken;

    if (repo && isBlockedPublicRepo(repo)) {
      throw new Error('보안 보호: 퍼블릭 저장소에는 개인 건강 기록을 저장할 수 없습니다. 별도 비공개 저장소를 입력해 주세요.');
    }

    let finalData = { ...data, updatedAt: new Date().toISOString() };
    let encPayload = await window.CareCrypto.encryptJson(finalData, passphrase);
    saveLocalEncCache(encPayload);

    if (!token || !repo) {
      return { synced: false, data: finalData, reason: 'no-token-or-repo' };
    }

    const url = `https://api.github.com/repos/${repo}/contents/${DATA_PATH}`;

    const getRes = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json'
      },
      cache: 'no-store'
    });

    let sha = undefined;
    if (getRes.ok) {
      const remoteMeta = await getRes.json();
      sha = remoteMeta.sha;
      try {
        const remoteEnc = JSON.parse(decodeGithubBase64(remoteMeta.content));
        const remoteDec = await window.CareCrypto.decryptJson(remoteEnc, passphrase);
        finalData = mergeCareData(finalData, remoteDec);
        encPayload = await window.CareCrypto.encryptJson(finalData, passphrase);
        saveLocalEncCache(encPayload);
      } catch {
        // overwrite if passphrase changed intentionally
      }
    } else if (getRes.status !== 404) {
      const errText = await getRes.text().catch(() => '');
      throw new Error(`GitHub 상태 확인 실패 (${getRes.status}): ${errText.slice(0, 120)}`);
    }

    const contentStr = JSON.stringify(encPayload, null, 2) + '\n';
    const putBody = {
      message: `Update encrypted care data (${new Date().toISOString().slice(0, 16)})`,
      content: encodeGithubBase64(contentStr)
    };
    if (sha) putBody.sha = sha;

    const putRes = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(putBody)
    });

    if (putRes.status === 409 && attempt < 2) {
      return pushEncryptedToGithub(finalData, passphrase, cfg, attempt + 1);
    }

    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => '');
      throw new Error(`GitHub 저장 실패 (${putRes.status}): ${errText.slice(0, 140)}`);
    }

    return { synced: true, data: finalData };
  }

  function downloadBackupJson(data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `parent-care-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  window.CareSync = {
    DEFAULT_REPO,
    DATA_PATH,
    loadDeviceConfig,
    saveDeviceConfig,
    clearPassphrase,
    loadLocalEncCache,
    saveLocalEncCache,
    createEmptyCareData,
    mergeCareData,
    fetchRemoteEncrypted,
    pushEncryptedToGithub,
    downloadBackupJson
  };
})();
