(function () {
  'use strict';

  let careState = {
    unlocked: false,
    loading: false,
    data: null,
    config: window.CareSync.loadDeviceConfig(),
    lockedMode: 'unlock', // 'unlock' | 'setup' | 'pair'
    showSettings: false,
    notesQuery: '',
    notesLimit: 5,
    editingNoteId: null,
    draftText: '',
    draftSource: 'text',
    recording: false,
    recordingTarget: 'note', // 'note' | 'ask'
    recordingSec: 0,
    recorderHandle: null,
    transcribing: false,
    synthesizing: false,
    saving: false,
    askDraft: '',
    askUseSearch: true,
    asking: false,
    askResult: null,
    askError: '',
    availableModels: [],
    statusError: '',
    lastAutoSyncAt: 0,
    activeTab: 'vitals', // 'vitals' | 'workouts' | 'notes'
    bpSlot: new Date().getHours() >= 16 ? 'evening' : 'morning',
    showLabForm: false,
    bpLogsLimit: 7,
    showRoutineEditor: false,
    editingRoutineId: null,
    routineDraftName: '',
    routineDraftTarget: '',
    routineDraftDays: [],
    loggingRoutineId: null,
    workoutLogsLimit: 5
  };

  let hooks = {
    onStateChange: () => {},
    onJumpTopic: () => {},
    showToast: () => {},
    copyText: () => {}
  };

  let activeContainer = null;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function formatDateTime(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${mm}/${dd} ${hh}:${min}`;
  }

  const DAY_NAMES_KO = ['일', '월', '화', '수', '목', '금', '토'];
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

  function getLocalDateStr(d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function ensureWorkouts(data) {
    if (!data) return { routines: [], routinesUpdatedAt: null, logs: [], deletedLogIds: [] };
    if (!data.workouts || typeof data.workouts !== 'object') {
      data.workouts = { routines: [], routinesUpdatedAt: null, logs: [], deletedLogIds: [] };
    }
    if (!Array.isArray(data.workouts.routines)) data.workouts.routines = [];
    if (!Array.isArray(data.workouts.logs)) data.workouts.logs = [];
    if (!Array.isArray(data.workouts.deletedLogIds)) data.workouts.deletedLogIds = [];
    return data.workouts;
  }

  function ensureVitals(data) {
    if (!data) return { bpLogs: [], deletedBpIds: [], labLogs: [], deletedLabIds: [] };
    if (!data.vitals || typeof data.vitals !== 'object') {
      data.vitals = { bpLogs: [], deletedBpIds: [], labLogs: [], deletedLabIds: [] };
    }
    if (!Array.isArray(data.vitals.bpLogs)) data.vitals.bpLogs = [];
    if (!Array.isArray(data.vitals.deletedBpIds)) data.vitals.deletedBpIds = [];
    if (!Array.isArray(data.vitals.labLogs)) data.vitals.labLogs = [];
    if (!Array.isArray(data.vitals.deletedLabIds)) data.vitals.deletedLabIds = [];
    return data.vitals;
  }

  function getDateDaysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return getLocalDateStr(d);
  }

  function classifyHomeBp(sys, dia) {
    if (sys >= 180 || dia >= 120) return { level: 'danger', label: '즉시 확인 필요 (≥180/120)' };
    if (sys >= 135 || dia >= 85) return { level: 'high', label: '병원 상담 기준 (≥135/85)' };
    if (sys >= 125 || dia >= 75) return { level: 'warn', label: '주의 구간 (125~134)' };
    return { level: 'ok', label: '안정 범위 (<125/75)' };
  }

  function classifyLdl(ldl) {
    if (ldl >= 190) return { level: 'high', label: '적극 치료 구간 (≥190)' };
    if (ldl >= 160) return { level: 'high', label: '높음 (160~189)' };
    if (ldl >= 130) return { level: 'warn', label: '경계 (130~159)' };
    return { level: 'ok', label: '정상 (<130)' };
  }

  function computeBpStats(bpLogs) {
    const list = Array.isArray(bpLogs) ? bpLogs : [];
    const cutoff = getDateDaysAgo(6); // today + past 6 days = 7 days
    const recent7 = list.filter((b) => (b.date || '') >= cutoff && Number(b.sys) > 0 && Number(b.dia) > 0);
    if (recent7.length === 0) return null;

    const avg = (arr) => ({
      count: arr.length,
      sys: Math.round(arr.reduce((s, x) => s + Number(x.sys), 0) / arr.length),
      dia: Math.round(arr.reduce((s, x) => s + Number(x.dia), 0) / arr.length)
    });

    const all = avg(recent7);
    const morning = recent7.filter((x) => x.slot === 'morning');
    const evening = recent7.filter((x) => x.slot === 'evening');
    return {
      ...all,
      status: classifyHomeBp(all.sys, all.dia),
      morning: morning.length > 0 ? avg(morning) : null,
      evening: evening.length > 0 ? avg(evening) : null
    };
  }

  function buildDoctorSummaryText(data) {
    const v = ensureVitals(data);
    const stats7 = computeBpStats(v.bpLogs);
    const lines = [`[가정혈압 · 혈액검사 요약 (${getLocalDateStr()})]`];
    if (stats7) {
      let line = `- 최근 7일 가정혈압 평균 (${stats7.count}회): ${stats7.sys}/${stats7.dia} mmHg`;
      const subs = [];
      if (stats7.morning) subs.push(`아침 ${stats7.morning.sys}/${stats7.morning.dia}`);
      if (stats7.evening) subs.push(`저녁 ${stats7.evening.sys}/${stats7.evening.dia}`);
      if (subs.length > 0) line += ` (${subs.join(' · ')})`;
      lines.push(line);
    } else {
      lines.push('- 최근 7일 가정혈압 기록 없음');
    }

    if (v.labLogs.length > 0) {
      const latest = v.labLogs[0];
      const parts = [];
      if (latest.ldl != null) parts.push(`LDL ${latest.ldl}`);
      if (latest.totalChol != null) parts.push(`총콜 ${latest.totalChol}`);
      if (latest.hdl != null) parts.push(`HDL ${latest.hdl}`);
      if (latest.tg != null) parts.push(`중성지방 ${latest.tg}`);
      if (latest.glucose != null) parts.push(`공복혈당 ${latest.glucose}`);
      if (latest.hba1c != null) parts.push(`HbA1c ${latest.hba1c}%`);
      if (latest.weight != null) parts.push(`체중 ${latest.weight}kg`);
      lines.push(`- 최근 혈액검사 (${latest.date}): ${parts.join(' / ')}`);
    }

    const recentList = v.bpLogs.slice(0, 14);
    if (recentList.length > 0) {
      lines.push('', '■ 최근 가정혈압 측정 기록');
      for (const b of recentList) {
        const slotKo = b.slot === 'morning' ? '아침' : b.slot === 'evening' ? '저녁' : '기타';
        const extras = [];
        if (b.pulse) extras.push(`맥박 ${b.pulse}`);
        if (b.note) extras.push(b.note);
        lines.push(`  ${b.date} ${slotKo}  ${b.sys}/${b.dia}${extras.length ? ` (${extras.join(', ')})` : ''}`);
      }
    }
    return lines.join('\n');
  }

  function getCurrentWeekDays() {
    const now = new Date();
    const todayStr = getLocalDateStr(now);
    const dayOfWeek = now.getDay(); // 0=Sun..6=Sat
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const dt = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const dateStr = getLocalDateStr(dt);
      days.push({
        dateStr,
        dayNum: dt.getDay(),
        label: DAY_NAMES_KO[dt.getDay()],
        dayOfMonth: dt.getDate(),
        isToday: dateStr === todayStr
      });
    }
    return days;
  }

  function formatRoutineDays(days) {
    const arr = Array.isArray(days) ? days.filter((d) => d >= 0 && d <= 6) : [];
    if (arr.length === 0) return '자유';
    if (arr.length === 7) return '매일';
    return WEEK_ORDER.filter((d) => arr.includes(d)).map((d) => DAY_NAMES_KO[d]).join('·');
  }

  function formatLogDateShort(dateStr) {
    if (!dateStr) return '';
    const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return dateStr;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const dow = isNaN(dt.getTime()) ? '' : ` (${DAY_NAMES_KO[dt.getDay()]})`;
    return `${m[2]}/${m[3]}${dow}`;
  }

  function guessDefaultMinutes(routine, logs) {
    if (!routine) return '';
    const prev = (logs || []).find((l) => (l.routineId === routine.id || (!l.routineId && l.name === routine.name)) && Number(l.minutes) > 0);
    if (prev) return String(prev.minutes);
    const match = String(routine.target || '').match(/(\d+)\s*분/);
    return match ? match[1] : '';
  }

  function formatAnswerHtml(rawText) {
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    const html = [];
    let inList = false;
    const inlineFormat = (s) => escapeHtml(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inList) {
          html.push('</ul>');
          inList = false;
        }
        continue;
      }
      const bulletMatch = line.match(/^[-*•]\s+(.*)$/);
      if (bulletMatch) {
        if (!inList) {
          html.push('<ul class="guide-list care-ask-list">');
          inList = true;
        }
        html.push(`<li>${inlineFormat(bulletMatch[1])}</li>`);
      } else {
        if (inList) {
          html.push('</ul>');
          inList = false;
        }
        html.push(`<p class="care-ask-p">${inlineFormat(line)}</p>`);
      }
    }
    if (inList) html.push('</ul>');
    return html.join('');
  }

  function findTopicTitle(topicKey) {
    if (!topicKey || !topicKey.includes('/')) return null;
    const [secId, topicId] = topicKey.split('/');
    const sections = window.CARE_SECTIONS || [];
    const sec = sections.find((s) => s.id === secId);
    if (!sec) return null;
    const topic = sec.topics.find((t) => t.id === topicId);
    if (!topic) return null;
    return { secId, topicId, label: `${sec.shortLabel} · ${topic.title}` };
  }

  function getLabel() {
    return (careState.data && careState.data.profile && careState.data.profile.label) || '우리 가족';
  }

  function getSidebarBadge() {
    if (!careState.unlocked || !careState.data) {
      return { title: '가족 건강 기록', sub: '잠김 🔒', unlocked: false };
    }
    const stats7 = computeBpStats(ensureVitals(careState.data).bpLogs);
    if (stats7) {
      return { title: `${getLabel()} 기록`, sub: `혈압 ${stats7.sys}/${stats7.dia}`, unlocked: true };
    }
    return { title: `${getLabel()} 기록`, sub: '혈압·LDL·운동', unlocked: true };
  }

  function getHomeSummary() {
    if (!careState.unlocked || !careState.data) {
      return { unlocked: false };
    }
    const v = ensureVitals(careState.data);
    const stats7 = computeBpStats(v.bpLogs);
    const latestLab = v.labLogs[0] || null;
    const summaryBits = [];
    if (stats7) summaryBits.push(`7일 혈압 평균 ${stats7.sys}/${stats7.dia}`);
    if (latestLab && latestLab.ldl != null) summaryBits.push(`최근 LDL ${latestLab.ldl}`);
    const syn = careState.data.synthesis;
    const firstUp = syn && Array.isArray(syn.upcoming) && syn.upcoming[0] ? syn.upcoming[0] : null;
    return {
      unlocked: true,
      label: getLabel(),
      ageInfo: (careState.data.profile && careState.data.profile.ageInfo) || '',
      nextUpcoming: summaryBits.length > 0
        ? summaryBits.join(' · ')
        : (firstUp ? `${firstUp.timing ? firstUp.timing + ' · ' : ''}${firstUp.title}` : '가정혈압 · LDL · 운동을 기록해 보세요')
    };
  }

  function getTopicNote(secId, topicId) {
    if (!careState.unlocked || !careState.data || !careState.data.synthesis) return null;
    const map = careState.data.synthesis.topicNotes;
    if (!map || typeof map !== 'object') return null;
    return map[`${secId}/${topicId}`] || null;
  }

  function needsSynthesisUpdate() {
    if (!careState.data) return null;
    const notes = careState.data.notes || [];
    const syn = careState.data.synthesis;
    if (!syn) {
      return notes.length > 0
        ? `기록 ${notes.length}건이 있습니다. 첫 맞춤 정리를 만들어 보세요.`
        : '프로필에 맞춰 첫 맞춤 정리를 생성해 보세요.';
    }
    const synTs = new Date(syn.generatedAt || 0).getTime();
    const changed = notes.filter((n) => new Date(n.updatedAt || n.createdAt || 0).getTime() > synTs);
    if (changed.length > 0) {
      return `마지막 정리 이후 새·수정 기록 ${changed.length}건이 있습니다.`;
    }
    const daysSince = Math.floor((Date.now() - synTs) / 86400000);
    if (daysSince >= 14) {
      return `마지막 정리 후 ${daysSince}일이 지났습니다. 최신 상태로 업데이트해 보세요.`;
    }
    return null;
  }

  async function init(options) {
    hooks = { ...hooks, ...(options || {}) };
    careState.config = window.CareSync.loadDeviceConfig();

    try {
      const remote = await window.CareSync.fetchRemoteEncrypted(careState.config);
      if (!remote.exists) careState.lockedMode = 'setup';
      if (remote.exists && careState.config.passphrase) {
        const decrypted = await window.CareCrypto.decryptJson(remote.payload, careState.config.passphrase);
        careState.data = decrypted;
        careState.unlocked = true;
        careState.lastAutoSyncAt = Date.now();
        if (remote.remoteWarning) careState.statusError = remote.remoteWarning;
        hooks.onStateChange();
      }
    } catch {
      // Wait for manual unlock
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (!careState.unlocked || !careState.config.githubToken || !careState.config.githubRepo) return;
      if (careState.saving || careState.synthesizing || careState.asking || careState.recording || careState.editingNoteId || careState.showSettings || careState.showLabForm || careState.loggingRoutineId || careState.showRoutineEditor || careState.draftText.trim() || careState.askDraft.trim()) return;
      if (Date.now() - careState.lastAutoSyncAt < 30000) return;
      silentRefreshFromRemote();
    });
  }

  async function silentRefreshFromRemote() {
    careState.lastAutoSyncAt = Date.now();
    try {
      const remote = await window.CareSync.fetchRemoteEncrypted(careState.config);
      if (remote.exists && remote.payload && remote.source === 'github-api') {
        const decrypted = await window.CareCrypto.decryptJson(remote.payload, careState.config.passphrase);
        const curTs = new Date((careState.data && careState.data.updatedAt) || 0).getTime();
        const remTs = new Date(decrypted.updatedAt || 0).getTime();
        if (remTs > curTs) {
          careState.data = window.CareSync.mergeCareData(careState.data, decrypted);
          hooks.onStateChange();
        }
      }
    } catch {
      // ignore transient error
    }
  }

  async function unlockWithPassphrase(passphrase, optionalToken, optionalRepo) {
    careState.statusError = '';
    careState.loading = true;
    rerenderIfActive();
    try {
      let changed = false;
      if (optionalToken && optionalToken.trim()) {
        careState.config.githubToken = optionalToken.trim();
        changed = true;
      }
      if (optionalRepo && optionalRepo.trim()) {
        careState.config.githubRepo = optionalRepo.trim();
        changed = true;
      }
      if (changed) window.CareSync.saveDeviceConfig(careState.config);

      const remote = await window.CareSync.fetchRemoteEncrypted(careState.config);
      if (!remote.exists || !remote.payload) {
        throw new Error('저장된 기록을 찾지 못했습니다. 비공개 저장소와 GitHub 토큰을 확인하시거나 처음이라면 "처음 시작하기"를 선택해 주세요.');
      }
      const decrypted = await window.CareCrypto.decryptJson(remote.payload, passphrase);
      careState.config.passphrase = passphrase;
      window.CareSync.saveDeviceConfig(careState.config);
      careState.data = decrypted;
      careState.unlocked = true;
      careState.loading = false;
      careState.lastAutoSyncAt = Date.now();
      if (remote.remoteWarning) careState.statusError = remote.remoteWarning;
      hooks.onStateChange();
      rerenderIfActive();
      hooks.showToast('가족 건강 기록을 열었습니다');
    } catch (err) {
      careState.loading = false;
      careState.statusError = err.message || '잠금 해제에 실패했습니다.';
      rerenderIfActive();
    }
  }

  async function refreshFromRemote() {
    if (!careState.unlocked || !careState.config.passphrase) return;
    careState.statusError = '';
    careState.loading = true;
    rerenderIfActive();
    try {
      const remote = await window.CareSync.fetchRemoteEncrypted(careState.config);
      if (remote.exists && remote.payload) {
        const decrypted = await window.CareCrypto.decryptJson(remote.payload, careState.config.passphrase);
        careState.data = window.CareSync.mergeCareData(careState.data, decrypted);
        hooks.showToast('최신 기록을 불러왔습니다');
      } else {
        hooks.showToast('원격 저장소에 아직 파일이 없습니다');
      }
    } catch (err) {
      careState.statusError = err.message || '새로고침 실패';
    } finally {
      careState.loading = false;
      hooks.onStateChange();
      rerenderIfActive();
    }
  }

  async function persistData(toastMsg) {
    careState.saving = true;
    careState.statusError = '';
    rerenderIfActive();
    try {
      const result = await window.CareSync.pushEncryptedToGithub(
        careState.data,
        careState.config.passphrase,
        careState.config
      );
      careState.data = result.data;
      hooks.onStateChange();
      if (toastMsg) {
        hooks.showToast(result.synced ? `${toastMsg} (암호화 동기화 완료)` : `${toastMsg} (이 기기에 저장됨)`);
      }
    } catch (err) {
      careState.statusError = err.message || '저장 중 오류가 발생했습니다.';
    } finally {
      careState.saving = false;
      rerenderIfActive();
    }
  }

  async function runSynthesis() {
    if (!careState.unlocked || !careState.data) return;
    if (!careState.config.apiKey) {
      careState.showSettings = true;
      careState.statusError = '맞춤 정리를 실행하려면 설정에서 AI API 키를 먼저 입력해 주세요.';
      rerenderIfActive();
      return;
    }
    careState.synthesizing = true;
    careState.statusError = '';
    rerenderIfActive();
    try {
      const { synthesis, usage } = await window.CareAI.synthesizeCareGuide(
        careState.data,
        window.CARE_SECTIONS || [],
        careState.config
      );
      careState.data.synthesis = synthesis;
      await persistData();
      const tokenNote = usage ? ` (토큰 ${usage.inputTokens + usage.outputTokens})` : '';
      hooks.showToast(`맞춤 정리를 업데이트했습니다${tokenNote}`);
    } catch (err) {
      careState.statusError = err.message || '맞춤 정리 생성에 실패했습니다.';
    } finally {
      careState.synthesizing = false;
      hooks.onStateChange();
      rerenderIfActive();
    }
  }

  async function runAskQuestion() {
    if (!careState.unlocked || !careState.data) return;
    const q = careState.askDraft.trim();
    if (!q) {
      hooks.showToast('질문을 먼저 입력하거나 말씀해 주세요');
      return;
    }
    if (!careState.config.apiKey) {
      careState.showSettings = true;
      careState.statusError = 'AI 질문을 사용하려면 설정에서 AI API 키를 먼저 입력해 주세요.';
      rerenderIfActive();
      return;
    }
    careState.asking = true;
    careState.askError = '';
    rerenderIfActive();
    try {
      const res = await window.CareAI.askCareQuestion(q, careState.data, careState.config, {
        useSearch: careState.askUseSearch
      });
      careState.askResult = { question: q, ...res };
    } catch (err) {
      careState.askError = err.message || '답변을 가져오지 못했습니다.';
    } finally {
      careState.asking = false;
      rerenderIfActive();
    }
  }

  async function toggleVoiceRecording(target = 'note') {
    if (!careState.config.apiKey) {
      careState.showSettings = true;
      careState.statusError = '음성 받아쓰기를 사용하려면 설정에서 AI API 키를 먼저 입력해 주세요.';
      rerenderIfActive();
      return;
    }

    if (careState.recording && careState.recorderHandle) {
      const activeTarget = careState.recordingTarget || 'note';
      const handle = careState.recorderHandle;
      careState.recording = false;
      careState.recorderHandle = null;
      careState.transcribing = true;
      careState.statusError = '';
      careState.askError = '';
      rerenderIfActive();
      try {
        const { blob, mimeType } = await handle.stop();
        if (!blob || blob.size < 200) throw new Error('녹음된 음성이 너무 짧습니다.');
        const { text } = await window.CareAI.transcribeAudio(blob, mimeType, careState.config);
        if (activeTarget === 'ask') {
          careState.askDraft = careState.askDraft ? `${careState.askDraft}\n${text}` : text;
          hooks.showToast('질문을 텍스트로 변환했습니다. 확인 후 물어보기를 누르세요.');
        } else {
          careState.draftText = careState.draftText ? `${careState.draftText}\n${text}` : text;
          careState.draftSource = 'voice';
          hooks.showToast('음성을 텍스트로 변환했습니다. 확인 후 저장해 주세요.');
        }
      } catch (err) {
        if (activeTarget === 'ask') careState.askError = err.message || '음성 변환에 실패했습니다.';
        else careState.statusError = err.message || '음성 변환에 실패했습니다.';
      } finally {
        careState.transcribing = false;
        rerenderIfActive();
      }
      return;
    }

    careState.statusError = '';
    careState.askError = '';
    careState.recordingTarget = target;
    try {
      careState.recordingSec = 0;
      careState.recorderHandle = await window.CareAI.startRecording(
        (sec) => {
          careState.recordingSec = sec;
          const timerEl = document.getElementById(target === 'ask' ? 'care-ask-rec-timer' : 'care-rec-timer');
          if (timerEl) timerEl.textContent = formatDuration(sec);
        },
        () => {
          if (careState.recording) toggleVoiceRecording(careState.recordingTarget);
        }
      );
      careState.recording = true;
      rerenderIfActive();
    } catch (err) {
      if (target === 'ask') careState.askError = err.message || '마이크 권한을 확인해 주세요.';
      else careState.statusError = err.message || '마이크 권한을 확인해 주세요.';
      rerenderIfActive();
    }
  }

  function cancelVoiceRecording() {
    if (careState.recorderHandle) {
      careState.recorderHandle.cancel();
      careState.recorderHandle = null;
    }
    careState.recording = false;
    careState.recordingSec = 0;
    rerenderIfActive();
  }

  function renderLockedHtml() {
    const mode = careState.lockedMode;
    const cfg = careState.config;

    return `
      <div class="article-meta-bar">
        <div class="breadcrumb">
          <button type="button" class="breadcrumb-link" data-go-home="1">← 목차</button>
          <span>가족 건강 기록 · 비공개 암호화</span>
        </div>
      </div>

      <h1 class="article-title">우리 가족 건강 기록</h1>
      <div class="tldr-box">
        <span class="tldr-label">보호</span>검사 수치·컨디션·돌봄 메모는 가족 비밀번호로 암호화되어 별도 비공개 저장소에만 보관됩니다.
      </div>

      <div class="filter-row" role="tablist">
        <button type="button" class="filter-pill ${mode === 'unlock' ? 'active' : ''}" data-care-mode="unlock">비밀번호로 열기</button>
        <button type="button" class="filter-pill ${mode === 'setup' ? 'active' : ''}" data-care-mode="setup">처음 시작하기</button>
        <button type="button" class="filter-pill ${mode === 'pair' ? 'active' : ''}" data-care-mode="pair">가족 기기 연결</button>
      </div>

      ${careState.statusError ? `<div class="care-error">${escapeHtml(careState.statusError)}</div>` : ''}

      ${mode === 'unlock' ? `
        <form id="care-unlock-form" class="care-card">
          <div class="care-field">
            <label for="care-unlock-pw">가족 비밀번호</label>
            <input id="care-unlock-pw" type="password" autocomplete="current-password" placeholder="가족이 정한 비밀번호 입력" required />
          </div>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="care-unlock-repo">비공개 저장소 (선택 · 새 기기일 때)</label>
              <input id="care-unlock-repo" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.githubRepo)}" placeholder="owner/private-repo" />
            </div>
            <div class="care-field">
              <label for="care-unlock-token">GitHub 토큰 (선택 · 교체 시 입력)</label>
              <input id="care-unlock-token" type="text" class="secret-input" autocomplete="off" spellcheck="false" value="" placeholder="github_pat_... (저장돼 있으면 비워두세요)" />
            </div>
          </div>
          <div class="care-form-actions">
            <button type="submit" class="care-primary-btn" ${careState.loading ? 'disabled' : ''}>
              ${careState.loading ? '여는 중…' : '열기'}
            </button>
          </div>
          <p class="care-hint">엄마·여동생 폰을 처음 연결할 때는 상단의 <strong>가족 기기 연결</strong>을 누르면 코드 한 번에 끝납니다.</p>
        </form>
      ` : ''}

      ${mode === 'setup' ? `
        <form id="care-setup-form" class="care-card">
          <h2 class="guide-subheading">1. 기본 정보 (비공개)</h2>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="setup-label">호칭</label>
              <input id="setup-label" type="text" value="엄마" required />
            </div>
            <div class="care-field">
              <label for="setup-age">연령대 / 체형 메모</label>
              <input id="setup-age" type="text" placeholder="예: 60대, 마른 체형" />
            </div>
          </div>
          <div class="care-field">
            <label for="setup-health">건강·검사·복용약 기본 메모</label>
            <textarea id="setup-health" rows="2" placeholder="예: 고혈압·이상지질혈증 관리, 복용 약 이름 등"></textarea>
          </div>
          <div class="care-field">
            <label for="setup-context">생활·운동 환경 메모</label>
            <textarea id="setup-context" rows="2" placeholder="예: 매일 산책, 실내 자전거, 주 2회 근력 운동 등"></textarea>
          </div>

          <div class="nav-divider"></div>
          <h2 class="guide-subheading">2. 가족 비밀번호 (암호화 키)</h2>
          <div class="care-field">
            <label for="setup-pw">가족 비밀번호 (10자 이상 권장 · 엄마·여동생과 공유)</label>
            <input id="setup-pw" type="password" autocomplete="new-password" minlength="4" placeholder="데이터를 암호화할 비밀번호" required />
          </div>

          <div class="nav-divider"></div>
          <h2 class="guide-subheading">3. 음성 받아쓰기 · AI 질문 (선택 · 기존 Gemini 키 재사용 가능)</h2>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="setup-provider">AI 제공자</label>
              <select id="setup-provider">
                <option value="gemini" ${cfg.provider === 'gemini' ? 'selected' : ''}>Google Gemini (추천)</option>
                <option value="openai" ${cfg.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
              </select>
            </div>
            <div class="care-field">
              <label for="setup-apikey">API 키 (이 기기에만 저장)</label>
              <input id="setup-apikey" type="text" class="secret-input" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.apiKey)}" placeholder="AIza... 또는 sk-..." />
            </div>
          </div>

          <div class="nav-divider"></div>
          <h2 class="guide-subheading">4. 가족 기기 자동 동기화 (비공개 GitHub 저장소)</h2>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="setup-gh-repo">비공개 저장소 (owner/repo)</label>
              <input id="setup-gh-repo" type="text" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.githubRepo)}" placeholder="owner/private-repo" />
            </div>
            <div class="care-field">
              <label for="setup-gh-token">GitHub Fine-grained PAT (Contents 쓰기 권한)</label>
              <input id="setup-gh-token" type="text" class="secret-input" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.githubToken)}" placeholder="github_pat_..." />
            </div>
          </div>

          <div class="care-form-actions">
            <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>
              ${careState.saving ? '생성 중…' : '가족 건강 공간 시작하기'}
            </button>
          </div>
        </form>
      ` : ''}

      ${mode === 'pair' ? `
        <form id="care-pair-form" class="care-card">
          <p class="care-hint" style="margin-top:0">먼저 설정한 기기의 <strong>설정 → 가족 기기 연결 코드 복사</strong>에서 받은 코드를 붙여넣으면, 엄마·여동생·아들 기기가 한 번에 연결됩니다.</p>
          <div class="care-field">
            <label for="pair-code">가족 기기 연결 코드</label>
            <textarea id="pair-code" rows="3" placeholder="CARECFG:..." required></textarea>
          </div>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="pair-pw">가족 비밀번호</label>
              <input id="pair-pw" type="password" placeholder="가족 비밀번호 입력" required />
            </div>
            <div class="care-field">
              <label for="pair-author">이 기기 작성자</label>
              <select id="pair-author">
                <option value="엄마">엄마</option>
                <option value="여동생" selected>여동생</option>
                <option value="아들">아들</option>
              </select>
            </div>
          </div>
          <div class="care-form-actions">
            <button type="submit" class="care-primary-btn" ${careState.loading ? 'disabled' : ''}>
              ${careState.loading ? '연결 중…' : '연결하고 열기'}
            </button>
          </div>
        </form>
      ` : ''}
    `;
  }

  function renderSettingsPanel() {
    const cfg = careState.config;
    const p = careState.data.profile || {};
    return `
      <section class="block care-settings-panel">
        <div class="care-panel-head">
          <h2 class="block-heading" style="margin:0;border:none;padding:0">설정 · 가족 기기 연결 · 백업</h2>
          <button type="button" id="care-close-settings" class="action-btn">닫기</button>
        </div>

        <form id="care-settings-form">
          <div class="care-grid-2">
            <div class="care-field">
              <label for="cfg-label">호칭</label>
              <input id="cfg-label" type="text" value="${escapeHtml(p.label || '엄마')}" />
            </div>
            <div class="care-field">
              <label for="cfg-age">연령대 / 체형</label>
              <input id="cfg-age" type="text" value="${escapeHtml(p.ageInfo || '')}" />
            </div>
          </div>
          <div class="care-field">
            <label for="cfg-author">이 기기 기본 작성자</label>
            <select id="cfg-author">
              <option value="엄마" ${cfg.author === '엄마' ? 'selected' : ''}>엄마</option>
              <option value="여동생" ${cfg.author === '여동생' ? 'selected' : ''}>여동생</option>
              <option value="아들" ${cfg.author === '아들' ? 'selected' : ''}>아들</option>
            </select>
          </div>
          <div class="care-field">
            <label for="cfg-health">건강·검사·복용약 기본 메모</label>
            <textarea id="cfg-health" rows="2">${escapeHtml(p.healthBasics || '')}</textarea>
          </div>
          <div class="care-field">
            <label for="cfg-context">생활·돌봄 환경 메모</label>
            <textarea id="cfg-context" rows="2">${escapeHtml(p.careContext || '')}</textarea>
          </div>

          <div class="nav-divider"></div>

          <div class="care-grid-2">
            <div class="care-field">
              <label for="cfg-provider">AI 제공자</label>
              <select id="cfg-provider">
                <option value="gemini" ${cfg.provider === 'gemini' ? 'selected' : ''}>Google Gemini (추천)</option>
                <option value="openai" ${cfg.provider === 'openai' ? 'selected' : ''}>OpenAI</option>
              </select>
            </div>
            <div class="care-field">
              <label for="cfg-apikey">AI API 키 (이 기기 전용)</label>
              <input id="cfg-apikey" type="text" class="secret-input" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.apiKey)}" placeholder="AIza... 또는 sk-..." />
            </div>
          </div>
          <div class="care-grid-2">
            <div class="care-field">
              <label for="cfg-stt-model">음성 받아쓰기 모델</label>
              <input id="cfg-stt-model" type="text" value="${escapeHtml(cfg.sttModel)}" />
            </div>
            <div class="care-field">
              <label for="cfg-agent-model">맞춤 정리 모델</label>
              <input id="cfg-agent-model" type="text" value="${escapeHtml(cfg.agentModel)}" />
            </div>
          </div>
          <div style="margin-bottom:10px">
            <button type="button" id="care-list-models" class="action-btn">사용 가능한 모델 확인</button>
            ${careState.availableModels.length > 0 ? `
              <div class="care-model-chips">
                ${careState.availableModels.map((m) => `<code class="care-chip">${escapeHtml(m)}</code>`).join('')}
              </div>
            ` : ''}
          </div>

          <div class="nav-divider"></div>

          <div class="care-grid-2">
            <div class="care-field">
              <label for="cfg-gh-token">GitHub 동기화 토큰 (Fine-grained PAT)</label>
              <input id="cfg-gh-token" type="text" class="secret-input" autocomplete="off" spellcheck="false" value="${escapeHtml(cfg.githubToken)}" placeholder="github_pat_..." />
            </div>
            <div class="care-field">
              <label for="cfg-gh-repo">비공개 저장소 (owner/repo)</label>
              <input id="cfg-gh-repo" type="text" value="${escapeHtml(cfg.githubRepo)}" placeholder="owner/private-repo" />
            </div>
          </div>
          <p class="care-hint">GitHub Fine-grained tokens에서 별도 <strong>비공개 저장소 1개만</strong> 선택하고 <strong>Contents: Read and write</strong> 권한만 부여하세요.</p>

          <div class="care-form-actions">
            <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>설정 저장</button>
            <button type="button" id="care-copy-pairing" class="action-btn">가족 기기 연결 코드 복사</button>
            <button type="button" id="care-export-backup" class="action-btn">원본 JSON 백업</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderWorkoutLogForm(routine, logs) {
    const todayStr = getLocalDateStr();
    const isCustom = !routine;
    const defaultMin = isCustom ? '' : guessDefaultMinutes(routine, logs);
    return `
      <form id="care-workout-log-form" class="workout-log-form" data-routine-id="${escapeHtml(isCustom ? 'custom' : routine.id)}">
        ${isCustom ? `
          <div class="care-field" style="margin-bottom:8px">
            <label for="wlog-name">운동 이름</label>
            <input id="wlog-name" type="text" placeholder="예: 동네 산책, 스트레칭, 계단 오르기" required />
          </div>
        ` : ''}
        <div class="workout-log-grid">
          <div class="care-field" style="margin-bottom:0">
            <label for="wlog-date">날짜</label>
            <input id="wlog-date" type="date" value="${escapeHtml(todayStr)}" required />
          </div>
          <div class="care-field" style="margin-bottom:0">
            <label for="wlog-minutes">시간 (분 · 선택)</label>
            <input id="wlog-minutes" type="number" min="1" max="600" inputmode="numeric" value="${escapeHtml(defaultMin)}" placeholder="예: 20" />
          </div>
          <div class="care-field" style="margin-bottom:0">
            <label for="wlog-hr">최고 심박 (선택)</label>
            <input id="wlog-hr" type="number" min="40" max="220" inputmode="numeric" placeholder="예: 130" />
          </div>
        </div>
        <div class="care-field" style="margin:8px 0 0">
          <label for="wlog-note">컨디션 · 메모 (선택)</label>
          <input id="wlog-note" type="text" placeholder="예: 땀 적당히 남, 무릎 괜찮음" />
        </div>
        <div class="care-form-actions" style="margin-top:10px">
          <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>
            ${careState.saving ? '저장 중…' : '운동 기록 저장'}
          </button>
          <button type="button" id="care-wlog-cancel" class="action-btn">취소</button>
        </div>
      </form>
    `;
  }

  function renderWorkoutSection(data) {
    const w = ensureWorkouts(data);
    const routines = w.routines;
    const logs = w.logs;
    const weekDays = getCurrentWeekDays();
    const weekDateSet = new Set(weekDays.map((d) => d.dateStr));
    const todayStr = getLocalDateStr();
    const todayDayNum = new Date().getDay();

    const logsByDate = new Map();
    let weekCount = 0;
    let weekMinutes = 0;
    for (const l of logs) {
      if (!l || !l.date) continue;
      if (!logsByDate.has(l.date)) logsByDate.set(l.date, []);
      logsByDate.get(l.date).push(l);
      if (weekDateSet.has(l.date)) {
        weekCount += 1;
        if (Number(l.minutes) > 0) weekMinutes += Number(l.minutes);
      }
    }

    const visibleLogs = logs.slice(0, careState.workoutLogsLimit);
    const remainingLogs = Math.max(0, logs.length - visibleLogs.length);
    const allSevenSelected = careState.routineDraftDays.length === 7;

    return `
      <section class="block">
        <div class="workout-sec-head">
          <h2 class="block-heading" style="margin:0;border:none;padding:0">이번 주 운동 체크</h2>
          <div class="workout-head-right">
            <span class="workout-week-stat">이번 주 ${weekCount}회${weekMinutes > 0 ? ` · ${weekMinutes}분` : ''}</span>
            <button type="button" id="care-toggle-routine-editor" class="action-btn ${careState.showRoutineEditor ? 'is-active' : ''}">
              ${careState.showRoutineEditor ? '편집 닫기' : '종목 편집'}
            </button>
          </div>
        </div>
        <div class="nav-divider" style="margin:8px 0 12px"></div>

        <div class="care-card">
          <!-- 7-Day Strip (Mon-Sun) -->
          <div class="workout-week" aria-label="이번 주 운동 현황">
            ${weekDays.map((d) => {
              const dayLogs = logsByDate.get(d.dateStr) || [];
              const hasLog = dayLogs.length > 0;
              return `
                <div class="workout-day ${d.isToday ? 'is-today' : ''} ${hasLog ? 'is-done' : ''}" title="${escapeHtml(d.dateStr)}${hasLog ? ` (${dayLogs.length}건)` : ''}">
                  <span class="workout-day-name">${d.label}</span>
                  <span class="workout-day-num">${d.dayOfMonth}</span>
                  <span class="workout-day-mark">${hasLog ? '✓' : '·'}</span>
                </div>
              `;
            }).join('')}
          </div>

          <!-- Collapsible Routine Editor -->
          ${careState.showRoutineEditor ? `
            <div class="workout-editor">
              <div class="workout-editor-title">${careState.editingRoutineId ? '운동 종목 수정' : '운동 종목 추가 · 변경'}</div>
              ${routines.length > 0 ? `
                <div class="workout-editor-list">
                  ${routines.map((r) => `
                    <div class="workout-editor-item ${careState.editingRoutineId === r.id ? 'is-editing' : ''}">
                      <div class="workout-editor-info">
                        <strong>${escapeHtml(r.name)}</strong>
                        <span class="care-tag">${escapeHtml(formatRoutineDays(r.days))}</span>
                        ${r.target ? `<span class="workout-target-inline">${escapeHtml(r.target)}</span>` : ''}
                      </div>
                      <div class="care-note-actions">
                        <button type="button" class="care-text-btn" data-edit-routine="${escapeHtml(r.id)}">수정</button>
                        <button type="button" class="care-text-btn care-text-danger" data-delete-routine="${escapeHtml(r.id)}">삭제</button>
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : ''}

              <form id="care-routine-form" class="workout-routine-form">
                <div class="care-grid-2">
                  <div class="care-field" style="margin-bottom:8px">
                    <label for="routine-name">운동 이름</label>
                    <input id="routine-name" type="text" value="${escapeHtml(careState.routineDraftName)}" placeholder="예: 실내 자전거, 수영, 빠르게 걷기" required />
                  </div>
                  <div class="care-field" style="margin-bottom:8px">
                    <label for="routine-target">목표 메모 (선택)</label>
                    <input id="routine-target" type="text" value="${escapeHtml(careState.routineDraftTarget)}" placeholder="예: 20분 · 심박 130" />
                  </div>
                </div>
                <div class="care-field" style="margin-bottom:8px">
                  <label>예정 요일 (선택 안 하면 '자유')</label>
                  <div class="day-chip-row">
                    <button type="button" id="routine-days-all" class="day-chip ${allSevenSelected ? 'active' : ''}">매일</button>
                    ${WEEK_ORDER.map((dayNum) => `
                      <button type="button" class="day-chip ${careState.routineDraftDays.includes(dayNum) ? 'active' : ''}" data-toggle-day="${dayNum}">${DAY_NAMES_KO[dayNum]}</button>
                    `).join('')}
                  </div>
                </div>
                <div class="care-form-actions" style="margin-top:8px">
                  <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>
                    ${careState.editingRoutineId ? '종목 수정 저장' : '종목 추가'}
                  </button>
                  ${careState.editingRoutineId ? `<button type="button" id="routine-edit-cancel" class="action-btn">수정 취소</button>` : ''}
                </div>
                <p class="care-hint" style="margin-top:6px">일정이 바뀌면 언제든 요일·목표를 수정할 수 있으며, 종목을 삭제해도 과거 운동 기록은 유지됩니다.</p>
              </form>
            </div>
          ` : ''}

          <!-- Routine Checklist Rows -->
          ${routines.length === 0 ? `
            ${!careState.showRoutineEditor ? `
              <div class="workout-empty">
                <span>자주 하는 운동(자전거, 수영, 걷기 등)을 등록하면 매일 버튼 한 번으로 시간·심박을 기록할 수 있습니다.</span>
                <button type="button" id="care-open-routine-editor" class="action-btn is-active">+ 운동 종목 추가</button>
              </div>
            ` : ''}
          ` : `
            <div class="workout-routine-list">
              ${routines.map((r) => {
                const todayMatches = (logsByDate.get(todayStr) || []).filter(
                  (l) => l.routineId === r.id || (!l.routineId && l.name === r.name)
                );
                const doneToday = todayMatches.length > 0;
                const isScheduledToday = Array.isArray(r.days) && r.days.includes(todayDayNum);
                const isLogging = careState.loggingRoutineId === r.id;
                const latestToday = todayMatches[0];
                const todaySummary = latestToday
                  ? [
                      latestToday.minutes ? `${latestToday.minutes}분` : '',
                      latestToday.maxHr ? `심박 ${latestToday.maxHr}` : ''
                    ].filter(Boolean).join(' · ')
                  : '';

                return `
                  <div class="workout-row-wrap ${doneToday ? 'is-done' : ''}">
                    <div class="workout-row">
                      <div class="workout-row-info">
                        <div class="workout-row-title">
                          <span class="workout-name">${escapeHtml(r.name)}</span>
                          <span class="care-tag">${escapeHtml(formatRoutineDays(r.days))}</span>
                          ${isScheduledToday && !doneToday ? `<span class="care-tag workout-today-tag">오늘 예정</span>` : ''}
                        </div>
                        <div class="workout-row-sub">
                          ${doneToday
                            ? `<span class="workout-done-badge">✓ 오늘 완료${todaySummary ? ` (${escapeHtml(todaySummary)})` : ''}</span>`
                            : ''}
                          ${r.target ? `<span class="workout-target">${escapeHtml(r.target)}</span>` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="${isLogging ? 'action-btn' : doneToday ? 'action-btn' : 'care-primary-btn workout-log-btn'}"
                        data-open-wlog="${escapeHtml(r.id)}"
                      >
                        ${isLogging ? '닫기' : doneToday ? '+ 추가' : '+ 기록'}
                      </button>
                    </div>
                    ${isLogging ? renderWorkoutLogForm(r, logs) : ''}
                  </div>
                `;
              }).join('')}
            </div>
          `}

          <div class="workout-footer-bar">
            <button type="button" class="care-text-btn" data-open-wlog="custom">
              ${careState.loggingRoutineId === 'custom' ? '기타 운동 입력 닫기' : '+ 목록에 없는 기타 운동 기록'}
            </button>
          </div>
          ${careState.loggingRoutineId === 'custom' ? renderWorkoutLogForm(null, logs) : ''}

          <!-- Recent Workout History -->
          ${logs.length > 0 ? `
            <div class="workout-history">
              <div class="workout-history-head">최근 운동 기록 (총 ${logs.length}건 · 영구 보관)</div>
              <div class="workout-log-list">
                ${visibleLogs.map((l) => {
                  const metrics = [];
                  if (l.minutes) metrics.push(`${l.minutes}분`);
                  if (l.maxHr) metrics.push(`심박 ${l.maxHr}`);
                  return `
                    <div class="workout-log-item">
                      <div class="workout-log-main">
                        <span class="workout-log-date">${escapeHtml(formatLogDateShort(l.date))}</span>
                        <strong class="workout-log-name">${escapeHtml(l.name || '운동')}</strong>
                        ${metrics.length > 0 ? `<span class="workout-log-metrics">${escapeHtml(metrics.join(' · '))}</span>` : ''}
                        ${l.note ? `<span class="workout-log-note">· ${escapeHtml(l.note)}</span>` : ''}
                        ${l.author ? `<span class="care-tag">${escapeHtml(l.author)}</span>` : ''}
                      </div>
                      <button type="button" class="care-text-btn care-text-danger" data-delete-wlog="${escapeHtml(l.id)}">삭제</button>
                    </div>
                  `;
                }).join('')}
              </div>
              ${remainingLogs > 0 ? `
                <div style="margin-top:8px;text-align:center">
                  <button type="button" id="care-wlog-more" class="action-btn">이전 운동 기록 더 보기 (${remainingLogs}건 남음)</button>
                </div>
              ` : ''}
            </div>
          ` : ''}
        </div>
      </section>
    `;
  }

  function renderVitalsSection(data) {
    const v = ensureVitals(data);
    const stats7 = computeBpStats(v.bpLogs);
    const latestLab = v.labLogs[0] || null;
    const prevLab = v.labLogs[1] || null;
    const todayStr = getLocalDateStr();
    const visibleBp = v.bpLogs.slice(0, careState.bpLogsLimit);
    const remainingBp = Math.max(0, v.bpLogs.length - visibleBp.length);

    let ldlDeltaHtml = '';
    if (latestLab && prevLab && latestLab.ldl != null && prevLab.ldl != null) {
      const diff = Math.round((Number(latestLab.ldl) - Number(prevLab.ldl)) * 10) / 10;
      if (diff !== 0) {
        const sign = diff > 0 ? '+' : '';
        ldlDeltaHtml = `<span class="vital-delta ${diff < 0 ? 'is-good' : 'is-bad'}">이전 대비 ${sign}${diff}</span>`;
      }
    }
    const ldlStatus = latestLab && latestLab.ldl != null ? classifyLdl(Number(latestLab.ldl)) : null;

    return `
      <!-- Summary Tiles: 7-Day Home BP + Latest LDL -->
      <section class="block" style="margin-bottom:20px">
        <div class="vital-summary-grid">
          <div class="vital-tile ${stats7 ? `is-${stats7.status.level}` : ''}">
            <div class="vital-tile-label">최근 7일 가정혈압 평균</div>
            ${stats7 ? `
              <div class="vital-tile-val">${stats7.sys} / ${stats7.dia} <span class="vital-unit">mmHg</span></div>
              <div class="vital-tile-sub">
                <span class="vital-badge is-${stats7.status.level}">${escapeHtml(stats7.status.label)}</span>
                <span>${stats7.count}회${stats7.morning ? ` · 아침 ${stats7.morning.sys}/${stats7.morning.dia}` : ''}${stats7.evening ? ` · 저녁 ${stats7.evening.sys}/${stats7.evening.dia}` : ''}</span>
              </div>
            ` : `
              <div class="vital-tile-empty">아직 기록 없음</div>
              <div class="vital-tile-sub">아침·저녁 1주일만 재면 평균이 자동 계산됩니다 (진료 기준 135/85)</div>
            `}
          </div>

          <div class="vital-tile ${ldlStatus ? `is-${ldlStatus.level}` : ''}">
            <div class="vital-tile-label">최근 혈액검사 (LDL)</div>
            ${latestLab && latestLab.ldl != null ? `
              <div class="vital-tile-val">${escapeHtml(latestLab.ldl)} <span class="vital-unit">mg/dL</span> ${ldlDeltaHtml}</div>
              <div class="vital-tile-sub">
                ${ldlStatus ? `<span class="vital-badge is-${ldlStatus.level}">${escapeHtml(ldlStatus.label)}</span>` : ''}
                <span>${escapeHtml(latestLab.date)}${latestLab.totalChol != null ? ` · 총콜 ${latestLab.totalChol}` : ''}${latestLab.glucose != null ? ` · 혈당 ${latestLab.glucose}` : ''}</span>
              </div>
            ` : `
              <div class="vital-tile-empty">검진 수치 미입력</div>
              <div class="vital-tile-sub">아래에서 검진 LDL 수치를 넣어두면 재검 시 변화를 바로 비교합니다</div>
            `}
          </div>
        </div>
      </section>

      <!-- Quick Home BP Logger -->
      <section class="block" style="margin-bottom:20px">
        <div class="workout-sec-head">
          <h2 class="block-heading" style="margin:0;border:none;padding:0">가정혈압 기록</h2>
          <div class="workout-head-right">
            <button type="button" class="care-text-btn" data-care-jump="vascular/home-monitoring">재는 법 보기 →</button>
          </div>
        </div>
        <div class="nav-divider" style="margin:8px 0 12px"></div>

        <form id="care-bp-form" class="care-card">
          <div class="bp-slot-row">
            <div class="day-chip-row" role="group" aria-label="측정 시간대">
              <button type="button" class="day-chip ${careState.bpSlot === 'morning' ? 'active' : ''}" data-bp-slot="morning">아침 (기상 후)</button>
              <button type="button" class="day-chip ${careState.bpSlot === 'evening' ? 'active' : ''}" data-bp-slot="evening">저녁 (취침 전)</button>
              <button type="button" class="day-chip ${careState.bpSlot === 'other' ? 'active' : ''}" data-bp-slot="other">기타</button>
            </div>
            <input id="bp-date" type="date" class="bp-date-input" value="${escapeHtml(todayStr)}" aria-label="측정 날짜" required />
          </div>

          <div class="bp-input-grid">
            <div class="care-field" style="margin-bottom:0">
              <label for="bp-sys">수축기 (위 혈압)</label>
              <input id="bp-sys" type="number" min="60" max="260" inputmode="numeric" placeholder="예: 132" required />
            </div>
            <div class="care-field" style="margin-bottom:0">
              <label for="bp-dia">이완기 (아래 혈압)</label>
              <input id="bp-dia" type="number" min="30" max="160" inputmode="numeric" placeholder="예: 82" required />
            </div>
            <div class="care-field" style="margin-bottom:0">
              <label for="bp-pulse">맥박 (선택)</label>
              <input id="bp-pulse" type="number" min="30" max="200" inputmode="numeric" placeholder="예: 70" />
            </div>
          </div>

          <div class="bp-bottom-row">
            <input id="bp-note" type="text" class="bp-note-input" placeholder="짧은 메모 (선택 · 예: 5분 안정, 약 먹기 전)" />
            <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>
              ${careState.saving ? '저장 중…' : '혈압 저장'}
            </button>
          </div>
        </form>

        ${v.bpLogs.length > 0 ? `
          <div class="care-card" style="margin-top:10px">
            <div class="workout-sec-head" style="margin-bottom:8px">
              <span class="workout-history-head" style="margin:0">최근 혈압 기록 (총 ${v.bpLogs.length}건)</span>
              <button type="button" id="care-copy-doctor-summary" class="action-btn">병원 보여주기용 요약 복사</button>
            </div>
            <div class="workout-log-list">
              ${visibleBp.map((b) => {
                const slotKo = b.slot === 'morning' ? '아침' : b.slot === 'evening' ? '저녁' : '기타';
                const cls = classifyHomeBp(Number(b.sys), Number(b.dia));
                return `
                  <div class="workout-log-item">
                    <div class="workout-log-main">
                      <span class="workout-log-date">${escapeHtml(formatLogDateShort(b.date))}</span>
                      <span class="care-tag">${slotKo}</span>
                      <strong class="bp-val is-${cls.level}">${b.sys} / ${b.dia}</strong>
                      ${b.pulse ? `<span class="workout-log-note">맥박 ${b.pulse}</span>` : ''}
                      ${b.note ? `<span class="workout-log-note">· ${escapeHtml(b.note)}</span>` : ''}
                    </div>
                    <button type="button" class="care-text-btn care-text-danger" data-delete-bp="${escapeHtml(b.id)}">삭제</button>
                  </div>
                `;
              }).join('')}
            </div>
            ${remainingBp > 0 ? `
              <div style="margin-top:8px;text-align:center">
                <button type="button" id="care-bp-more" class="action-btn">이전 혈압 기록 더 보기 (${remainingBp}건 남음)</button>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </section>

      <!-- Blood Lab Tracker (LDL / Cholesterol / Glucose / Weight) -->
      <section class="block">
        <div class="workout-sec-head">
          <h2 class="block-heading" style="margin:0;border:none;padding:0">혈액검사 · LDL 추이</h2>
          <button type="button" id="care-toggle-lab-form" class="action-btn ${careState.showLabForm ? 'is-active' : ''}">
            ${careState.showLabForm ? '입력 닫기' : '+ 검사 수치 입력'}
          </button>
        </div>
        <div class="nav-divider" style="margin:8px 0 12px"></div>

        ${careState.showLabForm ? `
          <form id="care-lab-form" class="care-card" style="margin-bottom:10px">
            <div class="workout-log-grid">
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-date">검사일</label>
                <input id="lab-date" type="date" value="${escapeHtml(todayStr)}" required />
              </div>
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-ldl">LDL 콜레스테롤</label>
                <input id="lab-ldl" type="number" step="0.1" inputmode="decimal" placeholder="예: 130" />
              </div>
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-total">총콜레스테롤</label>
                <input id="lab-total" type="number" step="0.1" inputmode="decimal" placeholder="예: 200" />
              </div>
            </div>
            <div class="workout-log-grid" style="margin-top:8px">
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-hdl">HDL (선택)</label>
                <input id="lab-hdl" type="number" step="0.1" inputmode="decimal" placeholder="예: 60" />
              </div>
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-tg">중성지방 (선택)</label>
                <input id="lab-tg" type="number" step="0.1" inputmode="decimal" placeholder="예: 100" />
              </div>
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-glucose">공복혈당 (선택)</label>
                <input id="lab-glucose" type="number" step="0.1" inputmode="decimal" placeholder="예: 95" />
              </div>
            </div>
            <div class="care-grid-2" style="margin-top:8px">
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-weight">체중 kg (선택)</label>
                <input id="lab-weight" type="number" step="0.1" inputmode="decimal" placeholder="예: 55.0" />
              </div>
              <div class="care-field" style="margin-bottom:0">
                <label for="lab-note">메모 (선택)</label>
                <input id="lab-note" type="text" placeholder="예: 국가건강검진, 약 복용 2개월 후" />
              </div>
            </div>
            <div class="care-form-actions" style="margin-top:10px">
              <button type="submit" class="care-primary-btn" ${careState.saving ? 'disabled' : ''}>검사 수치 저장</button>
              <button type="button" id="care-lab-cancel" class="action-btn">취소</button>
            </div>
          </form>
        ` : ''}

        ${v.labLogs.length === 0 ? `
          <div class="care-card">
            <p class="care-hint" style="margin:0">아직 등록된 혈액검사 수치가 없습니다. 상단 <strong>+ 검사 수치 입력</strong>으로 최근 검진 LDL·총콜레스테롤을 입력해 두면, 다음 재검 때 얼마나 내려갔는지 바로 비교할 수 있습니다.</p>
          </div>
        ` : `
          <div class="care-card">
            <div class="workout-log-list">
              ${v.labLogs.map((l) => {
                const items = [];
                if (l.ldl != null) items.push(`LDL ${l.ldl}`);
                if (l.totalChol != null) items.push(`총콜 ${l.totalChol}`);
                if (l.hdl != null) items.push(`HDL ${l.hdl}`);
                if (l.tg != null) items.push(`중성지방 ${l.tg}`);
                if (l.glucose != null) items.push(`혈당 ${l.glucose}`);
                if (l.weight != null) items.push(`${l.weight}kg`);
                return `
                  <div class="workout-log-item">
                    <div class="workout-log-main">
                      <span class="workout-log-date">${escapeHtml(l.date || '')}</span>
                      <strong class="workout-log-name">${escapeHtml(items.join(' · '))}</strong>
                      ${l.note ? `<span class="workout-log-note">· ${escapeHtml(l.note)}</span>` : ''}
                    </div>
                    <button type="button" class="care-text-btn care-text-danger" data-delete-lab="${escapeHtml(l.id)}">삭제</button>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `}
      </section>
    `;
  }

  function renderUnlockedHtml() {
    const data = careState.data;
    const p = data.profile || {};
    const label = p.label || '엄마';
    const syn = data.synthesis;
    const updatePrompt = needsSynthesisUpdate();
    const allNotes = Array.isArray(data.notes) ? data.notes : [];

    const q = careState.notesQuery.trim().toLowerCase();
    const filtered = q
      ? allNotes.filter((n) => (n.text || '').toLowerCase().includes(q) || (n.author || '').toLowerCase().includes(q))
      : allNotes;
    const visibleNotes = filtered.slice(0, careState.notesLimit);
    const remainingCount = Math.max(0, filtered.length - visibleNotes.length);

    return `
      <div class="article-meta-bar">
        <div class="breadcrumb">
          <button type="button" class="breadcrumb-link" data-go-home="1">← 목차</button>
          <span>${escapeHtml(label)} 건강 기록${careState.config.githubToken && careState.config.githubRepo ? '' : ' · (로컬 모드)'}</span>
        </div>
        <div class="article-actions">
          <button type="button" id="care-refresh" class="action-btn" ${careState.loading ? 'disabled' : ''}>새로고침</button>
          <button type="button" id="care-toggle-settings" class="action-btn ${careState.showSettings ? 'is-active' : ''}">설정</button>
          <button type="button" id="care-lock" class="action-btn">잠금</button>
        </div>
      </div>

      <h1 class="article-title">${escapeHtml(label)} 건강 기록${p.ageInfo ? ` · ${escapeHtml(p.ageInfo)}` : ''}</h1>

      ${careState.statusError ? `<div class="care-error">${escapeHtml(careState.statusError)}</div>` : ''}
      ${careState.showSettings ? renderSettingsPanel() : ''}

      <!-- Focused 3-Tab Switcher -->
      <div class="care-subtabs" role="tablist" aria-label="기록 화면 선택">
        <button type="button" class="care-subtab ${careState.activeTab === 'vitals' ? 'active' : ''}" data-care-tab="vitals" role="tab" aria-selected="${careState.activeTab === 'vitals'}">혈압 · 수치</button>
        <button type="button" class="care-subtab ${careState.activeTab === 'workouts' ? 'active' : ''}" data-care-tab="workouts" role="tab" aria-selected="${careState.activeTab === 'workouts'}">운동 체크</button>
        <button type="button" class="care-subtab ${careState.activeTab === 'notes' ? 'active' : ''}" data-care-tab="notes" role="tab" aria-selected="${careState.activeTab === 'notes'}">기록 · AI</button>
      </div>

      ${careState.activeTab === 'vitals' ? renderVitalsSection(data) : ''}

      ${careState.activeTab === 'workouts' ? renderWorkoutSection(data) : ''}

      ${careState.activeTab === 'notes' ? `
        ${updatePrompt && !careState.synthesizing ? `
          <div class="care-banner">
            <span>${escapeHtml(updatePrompt)}</span>
            <button type="button" id="care-banner-sync" class="care-banner-btn">맞춤 정리 업데이트</button>
          </div>
        ` : ''}

        <!-- AI Quick Ask -->
        <section class="block">
          <div class="workout-sec-head">
            <h2 class="block-heading" style="margin:0;border:none;padding:0">AI에게 짧게 물어보기</h2>
            <button type="button" id="care-run-synthesis" class="action-btn" ${careState.synthesizing ? 'disabled' : ''}>
              ${careState.synthesizing ? '정리 중…' : '맞춤 요약 새로고침'}
            </button>
          </div>
          <div class="nav-divider" style="margin:8px 0 12px"></div>
          <div class="care-card">
            ${careState.askError ? `<div class="care-error" style="margin-bottom:10px">${escapeHtml(careState.askError)}</div>` : ''}
            <textarea
              id="care-ask-input"
              class="care-textarea"
              rows="2"
              placeholder="혈압·콜레스테롤·약·식단·운동 등 궁금한 점을 물어보세요. 혈압·검사·운동 기록을 함께 참고해 짧게 답합니다."
            >${escapeHtml(careState.askDraft)}</textarea>

            <div class="care-ask-bar">
              <div class="care-ask-left">
                <button
                  type="button"
                  id="care-ask-voice-btn"
                  class="action-btn ${careState.recording && careState.recordingTarget === 'ask' ? 'is-recording-sm' : ''}"
                  ${careState.transcribing || careState.asking || (careState.recording && careState.recordingTarget !== 'ask') ? 'disabled' : ''}
                >
                  ${careState.recording && careState.recordingTarget === 'ask'
                    ? `■ 녹음 종료 (<span id="care-ask-rec-timer">${formatDuration(careState.recordingSec)}</span>)`
                    : careState.transcribing && careState.recordingTarget === 'ask'
                      ? '받아쓰는 중…'
                      : '● 말하기'}
                </button>
                ${careState.recording && careState.recordingTarget === 'ask' ? `<button type="button" id="care-ask-voice-cancel" class="action-btn">취소</button>` : ''}
                ${careState.config.provider !== 'openai' ? `
                  <label class="care-check-label">
                    <input type="checkbox" id="care-ask-search" ${careState.askUseSearch ? 'checked' : ''} />
                    <span>웹 검색</span>
                  </label>
                ` : ''}
              </div>
              <button type="button" id="care-ask-submit" class="care-primary-btn" ${careState.asking || careState.transcribing || careState.recording ? 'disabled' : ''}>
                ${careState.asking ? '답변 찾는 중…' : '물어보기'}
              </button>
            </div>

            ${careState.askResult ? `
              <div class="care-ask-answer">
                <div class="care-ask-answer-body">${formatAnswerHtml(careState.askResult.text)}</div>
                ${careState.askResult.sources && careState.askResult.sources.length > 0 ? `
                  <div class="care-ask-sources">
                    <span class="care-ask-sources-label">참고 출처:</span>
                    ${careState.askResult.sources.map((s) => `
                      <a href="${escapeHtml(s.uri)}" target="_blank" rel="noopener noreferrer" class="care-source-pill">${escapeHtml(s.title)}</a>
                    `).join('')}
                  </div>
                ` : ''}
                ${careState.askResult.searchFallbackNote ? `<div class="care-hint" style="margin-top:6px">${escapeHtml(careState.askResult.searchFallbackNote)}</div>` : ''}
                <div class="care-ask-foot">
                  <span class="care-meta-foot" style="margin:0">
                    ${escapeHtml(careState.askResult.modelUsed || '')}
                    ${careState.askResult.usedSearch ? ' · 웹 검색 ✓' : ''}
                  </span>
                  <div class="care-note-actions">
                    <button type="button" id="care-ask-save-note" class="care-text-btn">질문을 기록에 저장</button>
                    <button type="button" id="care-ask-clear" class="care-text-btn">닫기</button>
                  </div>
                </div>
              </div>
            ` : ''}
          </div>
        </section>

        <!-- AI Synthesis (Upcoming & Action Points) -->
        ${syn && ((syn.upcoming && syn.upcoming.length > 0) || (syn.actionPoints && syn.actionPoints.length > 0)) ? `
          ${syn.upcoming && syn.upcoming.length > 0 ? `
            <section class="block">
              <h2 class="block-heading">곧 챙길 일정 · 병원 확인 포인트</h2>
              <div class="myth-list">
                ${syn.upcoming.map((item) => {
                  const ref = findTopicTitle(item.relatedTopic);
                  return `
                    <div class="preview-box">
                      <div class="preview-label">${escapeHtml(item.timing || '예정')} · ${escapeHtml(item.title)}</div>
                      <div>${escapeHtml(item.detail)}</div>
                      ${ref ? `
                        <button type="button" class="myth-source-link" data-care-jump="${escapeHtml(ref.secId)}/${escapeHtml(ref.topicId)}">
                          관련 가이드: ${escapeHtml(ref.label)} →
                        </button>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            </section>
          ` : ''}

          ${syn.actionPoints && syn.actionPoints.length > 0 ? `
            <section class="block">
              <h2 class="block-heading">${escapeHtml(label)} 맞춤 실천 포인트</h2>
              <div class="myth-list">
                ${syn.actionPoints.map((item) => {
                  const ref = findTopicTitle(item.relatedTopic);
                  return `
                    <div class="myth-card">
                      <div class="care-focus-title">${escapeHtml(item.title)}</div>
                      <div class="fact-text">${escapeHtml(item.detail)}</div>
                      ${ref ? `
                        <button type="button" class="myth-source-link" data-care-jump="${escapeHtml(ref.secId)}/${escapeHtml(ref.topicId)}">
                          관련 가이드: ${escapeHtml(ref.label)} →
                        </button>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
              <div class="care-meta-foot">마지막 정리: ${escapeHtml(formatDateTime(syn.generatedAt))}</div>
            </section>
          ` : ''}
        ` : ''}

        <!-- Note Composer -->
        <section class="block">
          <h2 class="block-heading">진료 · 컨디션 메모 남기기</h2>
          <div class="care-card">
            <div class="care-composer-top">
              <button
                type="button"
                id="care-voice-btn"
                class="care-voice-btn ${careState.recording && careState.recordingTarget === 'note' ? 'is-recording' : ''}"
                ${careState.transcribing || (careState.recording && careState.recordingTarget !== 'note') ? 'disabled' : ''}
              >
                ${careState.recording && careState.recordingTarget === 'note'
                  ? `■ 녹음 종료 (<span id="care-rec-timer">${formatDuration(careState.recordingSec)}</span>)`
                  : careState.transcribing && careState.recordingTarget === 'note'
                    ? '음성 받아쓰는 중…'
                    : '● 말해서 받아쓰기'}
              </button>
              ${careState.recording && careState.recordingTarget === 'note' ? `<button type="button" id="care-voice-cancel" class="action-btn">취소</button>` : ''}

              <div class="care-author-switch" role="group" aria-label="작성자">
                <button type="button" class="care-pill-sm ${careState.config.author === '엄마' ? 'active' : ''}" data-set-author="엄마">엄마</button>
                <button type="button" class="care-pill-sm ${careState.config.author === '여동생' ? 'active' : ''}" data-set-author="여동생">여동생</button>
                <button type="button" class="care-pill-sm ${careState.config.author === '아들' ? 'active' : ''}" data-set-author="아들">아들</button>
              </div>
            </div>

            <textarea
              id="care-draft-input"
              class="care-textarea"
              rows="3"
              placeholder="병원 진료 내용, 처방 약, 증상이나 검진 결과 등을 편하게 적어두세요."
            >${escapeHtml(careState.draftText)}</textarea>

            <div class="care-composer-bottom">
              <span class="care-hint" style="margin:0">기록은 자동 삭제되지 않고 영구 보관됩니다.</span>
              <button type="button" id="care-save-note" class="care-primary-btn" ${careState.saving || careState.transcribing ? 'disabled' : ''}>
                ${careState.saving ? '저장 중…' : '기록 저장'}
              </button>
            </div>
          </div>
        </section>

        <!-- Permanent Cumulative Notes Archive -->
        <section class="block">
          <div class="care-archive-head">
            <h2 class="block-heading" style="margin:0;border:none;padding:0">누적 기록 (${allNotes.length}건)</h2>
            <input
              id="care-notes-search"
              class="care-mini-search"
              type="search"
              value="${escapeHtml(careState.notesQuery)}"
              placeholder="과거 기록 검색…"
            />
          </div>
          <div class="nav-divider" style="margin:8px 0 12px"></div>

          ${visibleNotes.length === 0 ? `
            <p class="care-hint">${q ? '검색과 일치하는 기록이 없습니다.' : '아직 작성된 기록이 없습니다.'}</p>
          ` : `
            <div class="myth-list">
              ${visibleNotes.map((note) => {
                const isEditing = careState.editingNoteId === note.id;
                if (isEditing) {
                  return `
                    <div class="myth-card">
                      <textarea id="care-edit-textarea" class="care-textarea" rows="3">${escapeHtml(note.text)}</textarea>
                      <div class="care-form-actions" style="margin-top:8px">
                        <button type="button" class="care-primary-btn" data-save-edit="${escapeHtml(note.id)}">수정 저장</button>
                        <button type="button" class="action-btn" data-cancel-edit="1">취소</button>
                      </div>
                    </div>
                  `;
                }
                return `
                  <div class="myth-card">
                    <div class="care-note-head">
                      <div class="care-note-meta">
                        <span>${escapeHtml(formatDateTime(note.createdAt))}</span>
                        <span class="care-tag">${escapeHtml(note.author || '가족')}</span>
                        ${note.source === 'voice' ? `<span class="care-tag care-tag-voice">음성</span>` : ''}
                        ${note.updatedAt && note.updatedAt !== note.createdAt ? `<span class="care-edited">수정됨</span>` : ''}
                      </div>
                      <div class="care-note-actions">
                        <button type="button" class="care-text-btn" data-edit-note="${escapeHtml(note.id)}">수정</button>
                        <button type="button" class="care-text-btn care-text-danger" data-delete-note="${escapeHtml(note.id)}">삭제</button>
                      </div>
                    </div>
                    <div class="care-note-body">${escapeHtml(note.text).replace(/\n/g, '<br>')}</div>
                  </div>
                `;
              }).join('')}
            </div>

            ${remainingCount > 0 ? `
              <div style="margin-top:12px;text-align:center">
                <button type="button" id="care-load-more" class="action-btn">이전 기록 더 보기 (${remainingCount}건 남음)</button>
              </div>
            ` : ''}
          `}
        </section>
      ` : ''}
    `;
  }

  function rerenderIfActive() {
    if (activeContainer && window.location.hash === '#family') {
      renderView(activeContainer);
    }
  }

  function renderView(container) {
    activeContainer = container;
    container.innerHTML = careState.unlocked ? renderUnlockedHtml() : renderLockedHtml();
    bindViewEvents(container);
  }

  function bindViewEvents(container) {
    container.querySelectorAll('[data-care-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.lockedMode = btn.dataset.careMode;
        careState.statusError = '';
        renderView(container);
      });
    });

    const unlockForm = container.querySelector('#care-unlock-form');
    if (unlockForm) {
      unlockForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const pw = container.querySelector('#care-unlock-pw').value;
        const tok = (container.querySelector('#care-unlock-token') || {}).value || '';
        const repo = (container.querySelector('#care-unlock-repo') || {}).value || '';
        unlockWithPassphrase(pw, tok.trim(), repo.trim());
      });
    }

    const setupForm = container.querySelector('#care-setup-form');
    if (setupForm) {
      setupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const label = container.querySelector('#setup-label').value.trim() || '엄마';
        const ageInfo = container.querySelector('#setup-age').value.trim();
        const healthBasics = container.querySelector('#setup-health').value.trim();
        const careContext = container.querySelector('#setup-context').value.trim();
        const passphrase = container.querySelector('#setup-pw').value;
        const provider = container.querySelector('#setup-provider').value;
        const apiKey = container.querySelector('#setup-apikey').value.trim();
        const githubRepo = container.querySelector('#setup-gh-repo').value.trim();
        const githubToken = container.querySelector('#setup-gh-token').value.trim();

        careState.config = {
          ...careState.config,
          passphrase,
          provider,
          apiKey,
          sttModel: provider === 'openai' ? 'gpt-transcribe' : 'gemini-3.8-flash',
          agentModel: provider === 'openai' ? 'gpt-4.1-mini' : 'gemini-3.8-flash',
          githubRepo,
          githubToken
        };
        window.CareSync.saveDeviceConfig(careState.config);
        careState.data = window.CareSync.createEmptyCareData({ label, ageInfo, healthBasics, careContext });
        careState.unlocked = true;
        await persistData('가족 건강 공간을 생성했습니다');
      });
    }

    const pairForm = container.querySelector('#care-pair-form');
    if (pairForm) {
      pairForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = container.querySelector('#pair-code').value.trim();
        const pw = container.querySelector('#pair-pw').value;
        const author = container.querySelector('#pair-author').value;
        careState.statusError = '';
        careState.loading = true;
        renderView(container);
        try {
          const decoded = await window.CareCrypto.decodePairingCode(code, pw);
          careState.config = { ...careState.config, ...decoded, passphrase: pw, author };
          window.CareSync.saveDeviceConfig(careState.config);
          await unlockWithPassphrase(pw);
          if (careState.unlocked) {
            const aiOk = careState.config.apiKey ? 'AI 키 ✓' : 'AI 키 없음';
            const ghOk = careState.config.githubToken && careState.config.githubRepo ? '동기화 ✓' : '로컬 전용';
            hooks.showToast(`기기 연결 완료 (${ghOk} · ${aiOk})`);
          }
        } catch (err) {
          careState.loading = false;
          careState.statusError = err.message || '연결 코드 복호화에 실패했습니다.';
          renderView(container);
        }
      });
    }

    const runBtn = container.querySelector('#care-run-synthesis');
    if (runBtn) runBtn.addEventListener('click', runSynthesis);
    const bannerBtn = container.querySelector('#care-banner-sync');
    if (bannerBtn) bannerBtn.addEventListener('click', runSynthesis);
    const refreshBtn = container.querySelector('#care-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', refreshFromRemote);

    const settingsBtn = container.querySelector('#care-toggle-settings');
    if (settingsBtn) {
      settingsBtn.addEventListener('click', () => {
        careState.showSettings = !careState.showSettings;
        renderView(container);
      });
    }
    const closeSettingsBtn = container.querySelector('#care-close-settings');
    if (closeSettingsBtn) {
      closeSettingsBtn.addEventListener('click', () => {
        careState.showSettings = false;
        renderView(container);
      });
    }

    const lockBtn = container.querySelector('#care-lock');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        cancelVoiceRecording();
        window.CareSync.clearPassphrase();
        careState.config.passphrase = '';
        careState.unlocked = false;
        careState.data = null;
        careState.showSettings = false;
        careState.askResult = null;
        careState.askDraft = '';
        careState.askError = '';
        careState.showRoutineEditor = false;
        careState.editingRoutineId = null;
        careState.loggingRoutineId = null;
        careState.showLabForm = false;
        careState.lockedMode = 'unlock';
        hooks.onStateChange();
        renderView(container);
        hooks.showToast('가족 건강 기록을 잠갔습니다');
      });
    }

    const voiceBtn = container.querySelector('#care-voice-btn');
    if (voiceBtn) voiceBtn.addEventListener('click', () => toggleVoiceRecording('note'));
    const voiceCancel = container.querySelector('#care-voice-cancel');
    if (voiceCancel) voiceCancel.addEventListener('click', cancelVoiceRecording);

    const draftInput = container.querySelector('#care-draft-input');
    if (draftInput) {
      draftInput.addEventListener('input', (e) => {
        careState.draftText = e.target.value;
        if (!careState.draftText.trim()) careState.draftSource = 'text';
      });
    }

    container.querySelectorAll('[data-set-author]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.config.author = btn.dataset.setAuthor;
        window.CareSync.saveDeviceConfig(careState.config);
        renderView(container);
      });
    });

    const saveNoteBtn = container.querySelector('#care-save-note');
    if (saveNoteBtn) {
      saveNoteBtn.addEventListener('click', async () => {
        const text = careState.draftText.trim();
        if (!text) {
          hooks.showToast('기록할 내용을 먼저 입력하거나 말씀해 주세요');
          return;
        }
        const now = new Date().toISOString();
        const note = {
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          createdAt: now,
          updatedAt: now,
          author: careState.config.author || '여동생',
          source: careState.draftSource || 'text',
          text
        };
        careState.data.notes = [note, ...(careState.data.notes || [])];
        careState.draftText = '';
        careState.draftSource = 'text';
        await persistData('기록을 저장했습니다');
      });
    }

    // Ask AI bindings
    const askInput = container.querySelector('#care-ask-input');
    if (askInput) {
      askInput.addEventListener('input', (e) => {
        careState.askDraft = e.target.value;
      });
      askInput.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          runAskQuestion();
        }
      });
    }
    const askVoiceBtn = container.querySelector('#care-ask-voice-btn');
    if (askVoiceBtn) askVoiceBtn.addEventListener('click', () => toggleVoiceRecording('ask'));
    const askVoiceCancel = container.querySelector('#care-ask-voice-cancel');
    if (askVoiceCancel) askVoiceCancel.addEventListener('click', cancelVoiceRecording);
    const askSearchCheck = container.querySelector('#care-ask-search');
    if (askSearchCheck) {
      askSearchCheck.addEventListener('change', (e) => {
        careState.askUseSearch = e.target.checked;
      });
    }
    const askSubmitBtn = container.querySelector('#care-ask-submit');
    if (askSubmitBtn) askSubmitBtn.addEventListener('click', runAskQuestion);
    const askClearBtn = container.querySelector('#care-ask-clear');
    if (askClearBtn) {
      askClearBtn.addEventListener('click', () => {
        careState.askResult = null;
        careState.askError = '';
        renderView(container);
      });
    }
    const askSaveNoteBtn = container.querySelector('#care-ask-save-note');
    if (askSaveNoteBtn) {
      askSaveNoteBtn.addEventListener('click', async () => {
        if (!careState.askResult || !careState.askResult.question) return;
        const now = new Date().toISOString();
        const note = {
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          createdAt: now,
          updatedAt: now,
          author: careState.config.author || '여동생',
          source: 'text',
          text: careState.askResult.question
        };
        careState.data.notes = [note, ...(careState.data.notes || [])];
        await persistData('질문을 누적 기록에 저장했습니다');
      });
    }

    // Settings form
    const settingsForm = container.querySelector('#care-settings-form');
    if (settingsForm) {
      const providerSel = container.querySelector('#cfg-provider');
      providerSel.addEventListener('change', () => {
        const sttInput = container.querySelector('#cfg-stt-model');
        const agentInput = container.querySelector('#cfg-agent-model');
        if (providerSel.value === 'openai') {
          if (sttInput.value.startsWith('gemini')) sttInput.value = 'gpt-transcribe';
          if (agentInput.value.startsWith('gemini')) agentInput.value = 'gpt-4.1-mini';
        } else {
          if (!sttInput.value.startsWith('gemini')) sttInput.value = 'gemini-3.8-flash';
          if (!agentInput.value.startsWith('gemini')) agentInput.value = 'gemini-3.8-flash';
        }
      });

      settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const newGhToken = container.querySelector('#cfg-gh-token').value.trim();
        if (newGhToken && !newGhToken.startsWith('github_pat_') && !newGhToken.startsWith('ghp_')) {
          careState.statusError = 'GitHub 토큰 형식이 올바르지 않습니다 (github_pat_... 로 시작해야 합니다).';
          renderView(container);
          return;
        }
        careState.data.profile = {
          label: container.querySelector('#cfg-label').value.trim() || '엄마',
          ageInfo: container.querySelector('#cfg-age').value.trim(),
          healthBasics: container.querySelector('#cfg-health').value.trim(),
          careContext: container.querySelector('#cfg-context').value.trim()
        };
        careState.config = {
          ...careState.config,
          author: container.querySelector('#cfg-author').value,
          provider: container.querySelector('#cfg-provider').value,
          apiKey: container.querySelector('#cfg-apikey').value.trim(),
          sttModel: container.querySelector('#cfg-stt-model').value.trim() || 'gemini-3.8-flash',
          agentModel: container.querySelector('#cfg-agent-model').value.trim() || 'gemini-3.8-flash',
          githubToken: newGhToken,
          githubRepo: container.querySelector('#cfg-gh-repo').value.trim()
        };
        window.CareSync.saveDeviceConfig(careState.config);
        careState.showSettings = false;
        await persistData('설정을 저장했습니다');
      });
    }

    const listModelsBtn = container.querySelector('#care-list-models');
    if (listModelsBtn) {
      listModelsBtn.addEventListener('click', async () => {
        const tempCfg = {
          provider: container.querySelector('#cfg-provider').value,
          apiKey: container.querySelector('#cfg-apikey').value.trim()
        };
        listModelsBtn.disabled = true;
        listModelsBtn.textContent = '조회 중…';
        try {
          careState.availableModels = await window.CareAI.fetchAvailableModels(tempCfg);
          careState.statusError = '';
        } catch (err) {
          careState.statusError = err.message || '모델 조회 실패';
        } finally {
          renderView(container);
        }
      });
    }

    const copyPairingBtn = container.querySelector('#care-copy-pairing');
    if (copyPairingBtn) {
      copyPairingBtn.addEventListener('click', async () => {
        try {
          const readVal = (sel, fallback) => {
            const el = container.querySelector(sel);
            return el ? el.value.trim() : (fallback || '');
          };
          const payload = {
            provider: readVal('#cfg-provider', careState.config.provider) || 'gemini',
            apiKey: readVal('#cfg-apikey', careState.config.apiKey),
            sttModel: readVal('#cfg-stt-model', careState.config.sttModel) || 'gemini-3.8-flash',
            agentModel: readVal('#cfg-agent-model', careState.config.agentModel) || 'gemini-3.8-flash',
            githubToken: readVal('#cfg-gh-token', careState.config.githubToken),
            githubRepo: readVal('#cfg-gh-repo', careState.config.githubRepo)
          };
          if (payload.githubToken && !payload.githubToken.startsWith('github_pat_') && !payload.githubToken.startsWith('ghp_')) {
            careState.statusError = 'GitHub 토큰 형식이 올바르지 않아 연결 코드를 만들 수 없습니다.';
            renderView(container);
            return;
          }
          if (payload.githubToken && payload.githubRepo) {
            copyPairingBtn.disabled = true;
            copyPairingBtn.textContent = '토큰 확인 중…';
            const checkRes = await fetch(`https://api.github.com/repos/${payload.githubRepo}`, {
              headers: {
                Authorization: `Bearer ${payload.githubToken}`,
                Accept: 'application/vnd.github+json'
              },
              cache: 'no-store'
            });
            copyPairingBtn.disabled = false;
            copyPairingBtn.textContent = '가족 기기 연결 코드 복사';
            if (!checkRes.ok) {
              careState.statusError = `현재 GitHub 토큰이 유효하지 않습니다 (${checkRes.status}). 확인 후 다시 복사해 주세요.`;
              renderView(container);
              return;
            }
          }
          careState.statusError = '';
          const code = await window.CareCrypto.encodePairingCode(payload, careState.config.passphrase);
          if (!payload.apiKey) {
            hooks.copyText(code, '코드 복사됨 (주의: AI API 키가 비어 있음)');
          } else if (!payload.githubToken || !payload.githubRepo) {
            hooks.copyText(code, '코드 복사됨 (주의: 비공개 저장소/토큰이 비어 있음)');
          } else {
            hooks.copyText(code, '연결 코드 복사 완료 (토큰 검증 ✓ · AI 키 ✓)');
          }
        } catch (err) {
          copyPairingBtn.disabled = false;
          copyPairingBtn.textContent = '가족 기기 연결 코드 복사';
          careState.statusError = err.message || '연결 코드 생성 실패';
          renderView(container);
        }
      });
    }

    const exportBtn = container.querySelector('#care-export-backup');
    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        window.CareSync.downloadBackupJson(careState.data);
        hooks.showToast('기록 JSON 백업 파일을 다운로드했습니다');
      });
    }

    container.querySelectorAll('[data-care-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [secId, topicId] = btn.dataset.careJump.split('/');
        hooks.onJumpTopic(secId, topicId);
      });
    });

    const notesSearch = container.querySelector('#care-notes-search');
    if (notesSearch) {
      notesSearch.addEventListener('input', (e) => {
        const pos = e.target.selectionStart;
        careState.notesQuery = e.target.value;
        careState.notesLimit = 5;
        renderView(container);
        const reInput = container.querySelector('#care-notes-search');
        if (reInput) {
          reInput.focus();
          reInput.setSelectionRange(pos, pos);
        }
      });
    }

    container.querySelectorAll('[data-edit-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.editingNoteId = btn.dataset.editNote;
        renderView(container);
      });
    });
    container.querySelectorAll('[data-cancel-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.editingNoteId = null;
        renderView(container);
      });
    });
    container.querySelectorAll('[data-save-edit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const noteId = btn.dataset.saveEdit;
        const ta = container.querySelector('#care-edit-textarea');
        const newText = ta ? ta.value.trim() : '';
        if (!newText) {
          hooks.showToast('내용이 비어 있습니다');
          return;
        }
        careState.data.notes = (careState.data.notes || []).map((n) =>
          n.id === noteId ? { ...n, text: newText, updatedAt: new Date().toISOString() } : n
        );
        careState.editingNoteId = null;
        await persistData('기록을 수정했습니다');
      });
    });
    container.querySelectorAll('[data-delete-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const noteId = btn.dataset.deleteNote;
        if (!window.confirm('이 기록을 삭제할까요?')) return;
        careState.data.notes = (careState.data.notes || []).filter((n) => n.id !== noteId);
        careState.data.deletedIds = Array.from(new Set([...(careState.data.deletedIds || []), noteId]));
        await persistData('기록을 삭제했습니다');
      });
    });

    const loadMoreBtn = container.querySelector('#care-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', () => {
        careState.notesLimit += 20;
        renderView(container);
      });
    }

    // Workout tracker bindings
    const toggleRoutineEditorBtn = container.querySelector('#care-toggle-routine-editor');
    if (toggleRoutineEditorBtn) {
      toggleRoutineEditorBtn.addEventListener('click', () => {
        careState.showRoutineEditor = !careState.showRoutineEditor;
        if (!careState.showRoutineEditor) {
          careState.editingRoutineId = null;
          careState.routineDraftName = '';
          careState.routineDraftTarget = '';
          careState.routineDraftDays = [];
        }
        renderView(container);
      });
    }
    const openRoutineEditorBtn = container.querySelector('#care-open-routine-editor');
    if (openRoutineEditorBtn) {
      openRoutineEditorBtn.addEventListener('click', () => {
        careState.showRoutineEditor = true;
        renderView(container);
      });
    }

    const routineNameInput = container.querySelector('#routine-name');
    if (routineNameInput) {
      routineNameInput.addEventListener('input', (e) => {
        careState.routineDraftName = e.target.value;
      });
    }
    const routineTargetInput = container.querySelector('#routine-target');
    if (routineTargetInput) {
      routineTargetInput.addEventListener('input', (e) => {
        careState.routineDraftTarget = e.target.value;
      });
    }

    const routineDaysAllBtn = container.querySelector('#routine-days-all');
    if (routineDaysAllBtn) {
      routineDaysAllBtn.addEventListener('click', () => {
        careState.routineDraftDays = careState.routineDraftDays.length === 7 ? [] : [1, 2, 3, 4, 5, 6, 0];
        renderView(container);
      });
    }
    container.querySelectorAll('[data-toggle-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.toggleDay);
        if (careState.routineDraftDays.includes(d)) {
          careState.routineDraftDays = careState.routineDraftDays.filter((x) => x !== d);
        } else {
          careState.routineDraftDays = [...careState.routineDraftDays, d];
        }
        renderView(container);
      });
    });

    container.querySelectorAll('[data-edit-routine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = ensureWorkouts(careState.data);
        const r = w.routines.find((item) => item.id === btn.dataset.editRoutine);
        if (!r) return;
        careState.editingRoutineId = r.id;
        careState.routineDraftName = r.name || '';
        careState.routineDraftTarget = r.target || '';
        careState.routineDraftDays = Array.isArray(r.days) ? [...r.days] : [];
        careState.showRoutineEditor = true;
        renderView(container);
      });
    });

    const routineEditCancelBtn = container.querySelector('#routine-edit-cancel');
    if (routineEditCancelBtn) {
      routineEditCancelBtn.addEventListener('click', () => {
        careState.editingRoutineId = null;
        careState.routineDraftName = '';
        careState.routineDraftTarget = '';
        careState.routineDraftDays = [];
        renderView(container);
      });
    }

    container.querySelectorAll('[data-delete-routine]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rid = btn.dataset.deleteRoutine;
        if (!window.confirm('이 운동 종목을 목록에서 삭제할까요? (기존 운동 기록은 그대로 유지됩니다)')) return;
        const w = ensureWorkouts(careState.data);
        w.routines = w.routines.filter((item) => item.id !== rid);
        w.routinesUpdatedAt = new Date().toISOString();
        if (careState.editingRoutineId === rid) {
          careState.editingRoutineId = null;
          careState.routineDraftName = '';
          careState.routineDraftTarget = '';
          careState.routineDraftDays = [];
        }
        if (careState.loggingRoutineId === rid) careState.loggingRoutineId = null;
        await persistData('운동 종목을 삭제했습니다');
      });
    });

    const routineForm = container.querySelector('#care-routine-form');
    if (routineForm) {
      routineForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = (container.querySelector('#routine-name').value || '').trim();
        const target = (container.querySelector('#routine-target').value || '').trim();
        if (!name) {
          hooks.showToast('운동 이름을 입력해 주세요');
          return;
        }
        const w = ensureWorkouts(careState.data);
        const days = Array.from(new Set(careState.routineDraftDays)).filter((d) => d >= 0 && d <= 6);
        const isEditing = Boolean(careState.editingRoutineId);
        if (isEditing) {
          w.routines = w.routines.map((item) =>
            item.id === careState.editingRoutineId ? { ...item, name, target, days } : item
          );
        } else {
          w.routines = [
            ...w.routines,
            {
              id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name,
              target,
              days
            }
          ];
        }
        w.routinesUpdatedAt = new Date().toISOString();
        careState.editingRoutineId = null;
        careState.routineDraftName = '';
        careState.routineDraftTarget = '';
        careState.routineDraftDays = [];
        await persistData(isEditing ? '운동 종목을 수정했습니다' : '운동 종목을 추가했습니다');
      });
    }

    container.querySelectorAll('[data-open-wlog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.openWlog;
        careState.loggingRoutineId = careState.loggingRoutineId === rid ? null : rid;
        renderView(container);
      });
    });

    const wlogCancelBtn = container.querySelector('#care-wlog-cancel');
    if (wlogCancelBtn) {
      wlogCancelBtn.addEventListener('click', () => {
        careState.loggingRoutineId = null;
        renderView(container);
      });
    }

    const wlogForm = container.querySelector('#care-workout-log-form');
    if (wlogForm) {
      wlogForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rid = wlogForm.dataset.routineId;
        const w = ensureWorkouts(careState.data);
        const routine = rid === 'custom' ? null : w.routines.find((item) => item.id === rid);
        const nameInput = container.querySelector('#wlog-name');
        const name = routine ? routine.name : (nameInput ? nameInput.value.trim() : '');
        if (!name) {
          hooks.showToast('운동 이름을 입력해 주세요');
          return;
        }
        const date = (container.querySelector('#wlog-date').value || '').trim() || getLocalDateStr();
        const minRaw = (container.querySelector('#wlog-minutes').value || '').trim();
        const hrRaw = (container.querySelector('#wlog-hr').value || '').trim();
        const note = (container.querySelector('#wlog-note').value || '').trim();

        const minutes = minRaw && Number(minRaw) > 0 ? Math.round(Number(minRaw)) : null;
        const maxHr = hrRaw && Number(hrRaw) > 0 ? Math.round(Number(hrRaw)) : null;

        const now = new Date().toISOString();
        const newLog = {
          id: `w_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date,
          routineId: routine ? routine.id : null,
          name,
          minutes,
          maxHr,
          note,
          author: careState.config.author || '엄마',
          createdAt: now,
          updatedAt: now
        };
        w.logs = [newLog, ...w.logs].sort((a, b) => {
          if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '');
          return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        });
        careState.loggingRoutineId = null;
        await persistData('운동 기록을 저장했습니다');
      });
    }

    container.querySelectorAll('[data-delete-wlog]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const logId = btn.dataset.deleteWlog;
        if (!window.confirm('이 운동 기록을 삭제할까요?')) return;
        const w = ensureWorkouts(careState.data);
        w.logs = w.logs.filter((l) => l.id !== logId);
        w.deletedLogIds = Array.from(new Set([...w.deletedLogIds, logId]));
        await persistData('운동 기록을 삭제했습니다');
      });
    });

    const wlogMoreBtn = container.querySelector('#care-wlog-more');
    if (wlogMoreBtn) {
      wlogMoreBtn.addEventListener('click', () => {
        careState.workoutLogsLimit += 15;
        renderView(container);
      });
    }

    // Sub-tab switcher
    container.querySelectorAll('[data-care-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.activeTab = btn.dataset.careTab;
        renderView(container);
      });
    });

    // Vitals: BP & Lab tracker bindings
    container.querySelectorAll('[data-bp-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        careState.bpSlot = btn.dataset.bpSlot;
        renderView(container);
      });
    });

    const bpForm = container.querySelector('#care-bp-form');
    if (bpForm) {
      bpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const sys = Math.round(Number((container.querySelector('#bp-sys').value || '').trim()));
        const dia = Math.round(Number((container.querySelector('#bp-dia').value || '').trim()));
        const pulseRaw = (container.querySelector('#bp-pulse').value || '').trim();
        const date = (container.querySelector('#bp-date').value || '').trim() || getLocalDateStr();
        const note = (container.querySelector('#bp-note').value || '').trim();

        if (!sys || !dia || sys < 60 || sys > 260 || dia < 30 || dia > 160) {
          hooks.showToast('수축기·이완기 혈압 숫자를 정확히 입력해 주세요');
          return;
        }
        const pulse = pulseRaw && Number(pulseRaw) > 0 ? Math.round(Number(pulseRaw)) : null;
        const v = ensureVitals(careState.data);
        const now = new Date().toISOString();
        const entry = {
          id: `bp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date,
          slot: careState.bpSlot || 'morning',
          sys,
          dia,
          pulse,
          note,
          author: careState.config.author || '엄마',
          createdAt: now,
          updatedAt: now
        };
        v.bpLogs = [entry, ...v.bpLogs].sort((a, b) => {
          if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '');
          return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        });
        await persistData(`혈압 ${sys}/${dia} 기록 완료`);
      });
    }

    container.querySelectorAll('[data-delete-bp]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.deleteBp;
        if (!window.confirm('이 혈압 기록을 삭제할까요?')) return;
        const v = ensureVitals(careState.data);
        v.bpLogs = v.bpLogs.filter((b) => b.id !== id);
        v.deletedBpIds = Array.from(new Set([...v.deletedBpIds, id]));
        await persistData('혈압 기록을 삭제했습니다');
      });
    });

    const bpMoreBtn = container.querySelector('#care-bp-more');
    if (bpMoreBtn) {
      bpMoreBtn.addEventListener('click', () => {
        careState.bpLogsLimit += 14;
        renderView(container);
      });
    }

    const copyDocBtn = container.querySelector('#care-copy-doctor-summary');
    if (copyDocBtn) {
      copyDocBtn.addEventListener('click', () => {
        const text = buildDoctorSummaryText(careState.data);
        hooks.copyText(text, '병원 보여주기용 혈압·검사 요약을 복사했습니다');
      });
    }

    const toggleLabBtn = container.querySelector('#care-toggle-lab-form');
    if (toggleLabBtn) {
      toggleLabBtn.addEventListener('click', () => {
        careState.showLabForm = !careState.showLabForm;
        renderView(container);
      });
    }
    const labCancelBtn = container.querySelector('#care-lab-cancel');
    if (labCancelBtn) {
      labCancelBtn.addEventListener('click', () => {
        careState.showLabForm = false;
        renderView(container);
      });
    }

    const labForm = container.querySelector('#care-lab-form');
    if (labForm) {
      labForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const parseNum = (sel) => {
          const el = container.querySelector(sel);
          const raw = el ? el.value.trim() : '';
          if (!raw) return null;
          const n = Number(raw);
          return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
        };
        const date = (container.querySelector('#lab-date').value || '').trim() || getLocalDateStr();
        const ldl = parseNum('#lab-ldl');
        const totalChol = parseNum('#lab-total');
        const hdl = parseNum('#lab-hdl');
        const tg = parseNum('#lab-tg');
        const glucose = parseNum('#lab-glucose');
        const weight = parseNum('#lab-weight');
        const note = (container.querySelector('#lab-note').value || '').trim();

        if (ldl == null && totalChol == null && hdl == null && tg == null && glucose == null && weight == null) {
          hooks.showToast('최소 1개 이상의 수치를 입력해 주세요');
          return;
        }
        const v = ensureVitals(careState.data);
        const now = new Date().toISOString();
        const entry = {
          id: `lab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date,
          ldl,
          totalChol,
          hdl,
          tg,
          glucose,
          weight,
          note,
          createdAt: now,
          updatedAt: now
        };
        v.labLogs = [entry, ...v.labLogs].sort((a, b) => {
          if ((b.date || '') !== (a.date || '')) return (b.date || '').localeCompare(a.date || '');
          return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
        });
        careState.showLabForm = false;
        await persistData('혈액검사 수치를 저장했습니다');
      });
    }

    container.querySelectorAll('[data-delete-lab]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.deleteLab;
        if (!window.confirm('이 혈액검사 기록을 삭제할까요?')) return;
        const v = ensureVitals(careState.data);
        v.labLogs = v.labLogs.filter((l) => l.id !== id);
        v.deletedLabIds = Array.from(new Set([...v.deletedLabIds, id]));
        await persistData('검사 기록을 삭제했습니다');
      });
    });
  }

  window.CareUI = {
    init,
    renderView,
    getLabel,
    getHomeSummary,
    getSidebarBadge,
    getTopicNote
  };
})();
