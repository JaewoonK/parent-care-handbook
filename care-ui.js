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
    lastAutoSyncAt: 0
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
    const count = Array.isArray(careState.data.notes) ? careState.data.notes.length : 0;
    return { title: `${getLabel()} 맞춤`, sub: `기록 ${count}건`, unlocked: true };
  }

  function getHomeSummary() {
    if (!careState.unlocked || !careState.data) {
      return { unlocked: false };
    }
    const syn = careState.data.synthesis;
    const firstUp = syn && Array.isArray(syn.upcoming) && syn.upcoming[0] ? syn.upcoming[0] : null;
    return {
      unlocked: true,
      label: getLabel(),
      ageInfo: (careState.data.profile && careState.data.profile.ageInfo) || '',
      nextUpcoming: firstUp ? `${firstUp.timing ? firstUp.timing + ' · ' : ''}${firstUp.title}` : ''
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
      if (careState.saving || careState.synthesizing || careState.asking || careState.recording || careState.editingNoteId || careState.showSettings || careState.draftText.trim() || careState.askDraft.trim()) return;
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
            <textarea id="setup-health" rows="2" placeholder="예: 당뇨 전단계, PET/CT 정상·주의집중력 저하, 알츠하이머 가족력 등"></textarea>
          </div>
          <div class="care-field">
            <label for="setup-context">생활·돌봄 환경 메모</label>
            <textarea id="setup-context" rows="2" placeholder="예: 매일 산책, 주간보호센터(월~토) 이용, 일요일 돌봄 부담 등"></textarea>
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
          <span>${escapeHtml(label)} 맞춤 기록${careState.config.githubToken && careState.config.githubRepo ? '' : ' · (로컬 모드)'}</span>
        </div>
        <div class="article-actions">
          <button type="button" id="care-run-synthesis" class="action-btn is-active" ${careState.synthesizing ? 'disabled' : ''}>
            ${careState.synthesizing ? '정리 중…' : '맞춤 정리 업데이트'}
          </button>
          <button type="button" id="care-refresh" class="action-btn" ${careState.loading ? 'disabled' : ''}>새로고침</button>
          <button type="button" id="care-toggle-settings" class="action-btn ${careState.showSettings ? 'is-active' : ''}">설정</button>
          <button type="button" id="care-lock" class="action-btn">잠금</button>
        </div>
      </div>

      <h1 class="article-title">${escapeHtml(label)} 건강 기록${p.ageInfo ? ` · ${escapeHtml(p.ageInfo)}` : ''}</h1>

      ${careState.statusError ? `<div class="care-error">${escapeHtml(careState.statusError)}</div>` : ''}
      ${careState.showSettings ? renderSettingsPanel() : ''}

      ${updatePrompt && !careState.synthesizing ? `
        <div class="care-banner">
          <span>${escapeHtml(updatePrompt)}</span>
          <button type="button" id="care-banner-sync" class="care-banner-btn">지금 업데이트</button>
        </div>
      ` : ''}

      <!-- Block 1: Voice + Text Note Composer -->
      <section class="block">
        <h2 class="block-heading">컨디션 · 식사 · 병원 기록 남기기</h2>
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
            placeholder="오늘 기력, 식사·단백질 소화, 걸음걸이, 기억 에피소드, 검사 수치 등을 편하게 말하거나 적어두세요."
          >${escapeHtml(careState.draftText)}</textarea>

          <div class="care-composer-bottom">
            <span class="care-hint" style="margin:0">기록은 자동 삭제되지 않고 영구 보관됩니다.</span>
            <button type="button" id="care-save-note" class="care-primary-btn" ${careState.saving || careState.transcribing ? 'disabled' : ''}>
              ${careState.saving ? '저장 중…' : '기록 저장'}
            </button>
          </div>
        </div>
      </section>

      <!-- Block 2: Upcoming & Doctor Prep (Highest Priority) -->
      ${syn ? `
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
            <div class="care-meta-foot">
              마지막 정리: ${escapeHtml(formatDateTime(syn.generatedAt))}
              ${syn.modelUsed ? ` · ${escapeHtml(syn.modelUsed)}` : ''}
              ${syn.usage ? ` · 토큰 ${syn.usage.inputTokens.toLocaleString()}/${syn.usage.outputTokens.toLocaleString()}` : ''}
            </div>
          </section>
        ` : ''}
      ` : `
        <section class="block">
          <div class="care-card">
            <p class="care-hint" style="margin:0">아직 맞춤 정리가 없습니다. 기록을 남긴 뒤 상단의 <strong>맞춤 정리 업데이트</strong>를 누르면 곧 챙길 검사와 ${escapeHtml(label)} 맞춤 포인트가 정리됩니다.</p>
          </div>
        </section>
      `}

      <!-- Block 4: Quick 1-Turn Ask AI (Right above Cumulative Notes) -->
      <section class="block">
        <h2 class="block-heading">AI에게 짧게 물어보기</h2>
        <div class="care-card">
          ${careState.askError ? `<div class="care-error" style="margin-bottom:10px">${escapeHtml(careState.askError)}</div>` : ''}
          <textarea
            id="care-ask-input"
            class="care-textarea"
            rows="2"
            placeholder="건강·식단·운동·돌봄 제도 등 궁금한 점을 물어보세요. 가족 기록을 참고해 짧게 답해드립니다."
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
                  ${careState.askResult.usage ? ` · 토큰 ${careState.askResult.usage.inputTokens.toLocaleString()}/${careState.askResult.usage.outputTokens.toLocaleString()}` : ''}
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

      <!-- Block 5: Permanent Cumulative Notes Archive -->
      <section class="block">
        <div class="care-archive-head">
          <h2 class="block-heading" style="margin:0;border:none;padding:0">누적 기록 (${allNotes.length}건 · 영구 보관)</h2>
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
          <p class="care-hint">${q ? '검색과 일치하는 기록이 없습니다.' : '아직 작성된 기록이 없습니다. 위에서 첫 기록을 남겨보세요.'}</p>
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
