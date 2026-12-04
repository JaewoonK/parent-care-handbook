(function () {
  'use strict';

  const READ_KEY = 'parent_care_read_v1';
  const FONT_KEY = 'parent_care_large_font_v1';

  const els = {
    sidebar: document.getElementById('sidebar'),
    backdrop: document.getElementById('sidebar-backdrop'),
    menuToggle: document.getElementById('menu-toggle'),
    menuClose: document.getElementById('menu-close'),
    fontToggleBtn: document.getElementById('font-toggle-btn'),
    mobileFontBtn: document.getElementById('mobile-font-btn'),
    mobileSearchBtn: document.getElementById('mobile-search-btn'),
    mobileStageLabel: document.getElementById('mobile-stage-label'),
    mobileTopicLabel: document.getElementById('mobile-topic-label'),
    searchInput: document.getElementById('search-input'),
    searchResults: document.getElementById('search-results'),
    navContainer: document.getElementById('nav-container'),
    careNavBtn: document.getElementById('care-nav-btn'),
    careNavTitle: document.getElementById('care-nav-title'),
    careNavSub: document.getElementById('care-nav-sub'),
    sectionList: document.getElementById('section-list'),
    activeSectionHeading: document.getElementById('active-section-heading'),
    sectionProgress: document.getElementById('section-progress'),
    topicList: document.getElementById('topic-list'),
    article: document.getElementById('topic-article'),
    toast: document.getElementById('toast')
  };

  function getSections() {
    return window.CARE_SECTIONS || [];
  }

  let state = {
    view: 'home', // 'home' | 'topic' | 'family'
    secId: getSections()[0] ? getSections()[0].id : 'vascular',
    topicId: getSections()[0] && getSections()[0].topics[0] ? getSections()[0].topics[0].id : '',
    mythFilter: 'all',
    readSet: loadReadSet(),
    largeFont: loadLargeFont()
  };

  let toastTimer = null;

  function loadReadSet() {
    try {
      const raw = localStorage.getItem(READ_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  }

  function saveReadSet() {
    try {
      localStorage.setItem(READ_KEY, JSON.stringify([...state.readSet]));
    } catch {
      // ignore
    }
  }

  function loadLargeFont() {
    try {
      return localStorage.getItem(FONT_KEY) === '1';
    } catch {
      return false;
    }
  }

  function applyFontSize() {
    document.body.classList.toggle('font-large', state.largeFont);
    const label = state.largeFont ? '가-' : '가+';
    if (els.fontToggleBtn) {
      els.fontToggleBtn.textContent = label;
      els.fontToggleBtn.classList.toggle('is-active', state.largeFont);
    }
    if (els.mobileFontBtn) {
      els.mobileFontBtn.textContent = label;
      els.mobileFontBtn.classList.toggle('is-active', state.largeFont);
    }
  }

  function toggleLargeFont() {
    state.largeFont = !state.largeFont;
    try {
      localStorage.setItem(FONT_KEY, state.largeFont ? '1' : '0');
    } catch {
      // ignore
    }
    applyFontSize();
    showToast(state.largeFont ? '큰 글씨로 바꿨습니다' : '기본 글씨로 바꿨습니다');
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function topicKey(secId, topicId) {
    return `${secId}/${topicId}`;
  }

  function findSection(secId) {
    const list = getSections();
    return list.find((s) => s.id === secId) || list[0];
  }

  function findTopic(sec, topicId) {
    if (!sec) return null;
    return sec.topics.find((t) => t.id === topicId) || sec.topics[0];
  }

  function getFlatTopicOrder() {
    const out = [];
    for (const s of getSections()) {
      for (const t of s.topics) {
        out.push({ secId: s.id, secShort: s.shortLabel, topicId: t.id, title: t.title });
      }
    }
    return out;
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2200);
  }

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch {
      showToast('복사에 실패했습니다. 직접 선택해 복사해 주세요.');
    }
  }

  function buildShareSummary(sec, topic) {
    const lines = [`[부모님 건강 핸드북 · ${sec.shortLabel}] ${topic.title}`, '', `핵심: ${topic.tldr}`];
    if (topic.myths && topic.myths.length > 0) {
      lines.push('', '■ 오해 vs 팩트');
      for (const m of topic.myths) {
        lines.push(`- 오해: ${m.myth}`);
        lines.push(`  → 팩트: ${m.fact}`);
        if (m.source) lines.push(`  (근거: ${m.source})`);
      }
    }
    if (topic.metrics && topic.metrics.length > 0) {
      lines.push('', '■ 핵심 기준');
      for (const item of topic.metrics) lines.push(`- ${item.label}: ${item.value}`);
    }
    if (topic.redFlags && topic.redFlags.length > 0) {
      lines.push('', '■ 병원 확인 신호');
      for (const flag of topic.redFlags) lines.push(`- ${flag}`);
    }
    return lines.join('\n');
  }

  function navigateHome(opts = {}) {
    state.view = 'home';
    if (!opts.skipHash && window.location.hash !== '' && window.location.hash !== '#home') {
      window.location.hash = '#home';
    }
    renderSidebar();
    renderHome();
    if (!opts.keepDrawerOpen) closeDrawer();
    if (!opts.keepScroll) window.scrollTo(0, 0);
  }

  function navigateFamily(opts = {}) {
    state.view = 'family';
    if (window.location.hash !== '#family' && !opts.skipHash) {
      window.location.hash = '#family';
    }
    renderSidebar();
    const badge = window.CareUI ? window.CareUI.getSidebarBadge() : { title: '가족 건강 기록' };
    els.mobileStageLabel.textContent = '우리 가족';
    els.mobileTopicLabel.textContent = badge.title;
    document.title = `${badge.title} · 부모님 건강 핸드북`;
    if (window.CareUI) window.CareUI.renderView(els.article);
    if (!opts.keepDrawerOpen) closeDrawer();
    if (!opts.keepScroll) window.scrollTo(0, 0);
  }

  function navigate(secId, topicId, opts = {}) {
    if (secId === 'home') {
      navigateHome(opts);
      return;
    }
    if (secId === 'family') {
      navigateFamily(opts);
      return;
    }
    const sec = findSection(secId);
    const topic = findTopic(sec, topicId);
    if (!sec || !topic) return;

    state.view = 'topic';
    state.secId = sec.id;
    state.topicId = topic.id;

    const targetHash = `#${sec.id}/${topic.id}`;
    if (window.location.hash !== targetHash && !opts.skipHash) {
      window.location.hash = targetHash;
    }

    renderSidebar();
    renderArticle(sec, topic);
    if (!opts.keepDrawerOpen) closeDrawer();
    if (!opts.keepScroll) window.scrollTo(0, 0);
  }

  function parseHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash || hash === 'home') return { secId: 'home', topicId: '' };
    if (hash === 'family') return { secId: 'family', topicId: '' };
    const [secId, topicId] = hash.split('/');
    const sec = findSection(secId);
    const topic = findTopic(sec, topicId);
    return { secId: sec.id, topicId: topic.id };
  }

  function renderSidebar() {
    const sections = getSections();
    const activeSec = findSection(state.secId);

    if (els.careNavBtn && window.CareUI) {
      const badge = window.CareUI.getSidebarBadge();
      els.careNavTitle.textContent = badge.title;
      els.careNavSub.textContent = badge.sub;
      els.careNavBtn.classList.toggle('active', state.view === 'family');
    }

    els.sectionList.innerHTML = sections.map((sec) => {
      const isActive = state.view === 'topic' && sec.id === activeSec.id;
      return `
        <button
          type="button"
          class="stage-btn ${isActive ? 'active' : ''}"
          data-sec="${escapeHtml(sec.id)}"
          role="tab"
          aria-selected="${isActive}"
        >
          ${escapeHtml(sec.shortLabel)}
        </button>
      `;
    }).join('');

    els.activeSectionHeading.textContent = activeSec.title;
    if (els.sectionProgress) els.sectionProgress.textContent = '';

    els.topicList.innerHTML = activeSec.topics.map((topic) => {
      const isActive = state.view === 'topic' && topic.id === state.topicId;
      return `
        <li>
          <button
            type="button"
            class="topic-btn ${isActive ? 'active' : ''}"
            data-sec="${escapeHtml(activeSec.id)}"
            data-topic="${escapeHtml(topic.id)}"
          >
            <span class="topic-dot" aria-hidden="true"></span>
            <span>${escapeHtml(topic.title)}</span>
          </button>
        </li>
      `;
    }).join('');
  }

  function renderHome() {
    els.mobileStageLabel.textContent = '부모님 건강 핸드북';
    els.mobileTopicLabel.textContent = '목차';
    document.title = '부모님 건강 핸드북 · 목차';

    const summary = window.CareUI ? window.CareUI.getHomeSummary() : { unlocked: false };
    const familyBar = summary.unlocked
      ? `
        <button type="button" class="home-care-bar" data-open-family="1">
          <div class="home-care-main">
            <div class="home-care-title">${escapeHtml(summary.label)} 혈압 · 수치 · 운동 기록</div>
            ${summary.nextUpcoming ? `<div class="home-care-next">${escapeHtml(summary.nextUpcoming)}</div>` : ''}
          </div>
          <span class="home-care-cta">기록 열기 →</span>
        </button>
      `
      : `
        <button type="button" class="home-care-bar is-locked" data-open-family="1">
          <div class="home-care-main">
            <div class="home-care-title" style="font-weight:600">우리 가족 혈압 · 수치 · 운동 기록 열기 →</div>
          </div>
        </button>
      `;

    els.article.innerHTML = `
      <div class="home-header">
        <h1 class="article-title" style="margin:0">부모님 건강 핸드북</h1>
        <p class="home-sub">혈압 · LDL · 뇌졸중 예방 핵심 가이드. 글씨가 작으면 상단 <strong>가+</strong>를 누르세요.</p>
      </div>

      ${familyBar}

      <div class="toc-grid">
        ${getSections().map((sec) => `
          <section class="toc-card ${sec.priority ? 'is-priority' : ''}">
            <div class="toc-card-head">
              <span class="toc-card-title">${escapeHtml(sec.title)}</span>
              ${sec.priority ? `<span class="toc-priority-badge">최우선</span>` : ''}
            </div>
            <ul class="toc-list">
              ${sec.topics.map((topic) => `
                <li>
                  <button
                    type="button"
                    class="toc-link"
                    data-jump-sec="${escapeHtml(sec.id)}"
                    data-jump-topic="${escapeHtml(topic.id)}"
                  >
                    <span class="topic-dot" aria-hidden="true"></span>
                    <span>${escapeHtml(topic.title)}</span>
                  </button>
                </li>
              `).join('')}
            </ul>
          </section>
        `).join('')}
      </div>

      <footer class="disclaimer">
        대한고혈압학회 · 대한지질·동맥경화학회 · 대한뇌졸중학회 · 대한노인의학회 기준을 바탕으로 정리한 가족 참고용 요약입니다.
        개별 약물 처방·용량 조절 및 응급 증상은 반드시 담당 전문의 진료를 우선합니다.
      </footer>
    `;
  }

  function renderMythIndex() {
    const sections = getSections();
    const allMyths = [];
    for (const s of sections) {
      for (const t of s.topics) {
        if (t.isMythIndex || !t.myths || t.myths.length === 0) continue;
        for (const m of t.myths) {
          allMyths.push({
            secId: s.id,
            secShort: s.shortLabel,
            topicId: t.id,
            topicTitle: t.title,
            myth: m.myth,
            fact: m.fact,
            source: m.source || ''
          });
        }
      }
    }

    const filterOptions = [
      { id: 'all', label: `전체 (${allMyths.length})` },
      ...sections.map((s) => {
        const count = allMyths.filter((m) => m.secId === s.id).length;
        return { id: s.id, label: `${s.shortLabel} (${count})` };
      }).filter((f) => !f.label.endsWith('(0)'))
    ];

    const filtered = state.mythFilter === 'all' ? allMyths : allMyths.filter((m) => m.secId === state.mythFilter);

    return `
      <div class="filter-row" role="group" aria-label="영역 필터">
        ${filterOptions.map((opt) => `
          <button type="button" class="filter-pill ${state.mythFilter === opt.id ? 'active' : ''}" data-myth-filter="${escapeHtml(opt.id)}">
            ${escapeHtml(opt.label)}
          </button>
        `).join('')}
      </div>
      <div class="myth-list">
        ${filtered.map((item) => `
          <div class="myth-card">
            <div class="myth-row">
              <span class="badge badge-myth">오해</span>
              <span class="myth-text">${escapeHtml(item.myth)}</span>
            </div>
            <div class="myth-row">
              <span class="badge badge-fact">팩트</span>
              <span class="fact-text">${escapeHtml(item.fact)}</span>
            </div>
            ${item.source ? `<div class="myth-source">근거: ${escapeHtml(item.source)}</div>` : ''}
            <button type="button" class="myth-source-link" data-jump-sec="${escapeHtml(item.secId)}" data-jump-topic="${escapeHtml(item.topicId)}">
              ${escapeHtml(item.secShort)} · ${escapeHtml(item.topicTitle)} 자세히 보기 →
            </button>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderArticle(sec, topic) {
    els.mobileStageLabel.textContent = sec.shortLabel;
    els.mobileTopicLabel.textContent = topic.title;
    document.title = `${topic.title} · 부모님 건강 핸드북`;

    const isRead = state.readSet.has(topicKey(sec.id, topic.id));
    const flatOrder = getFlatTopicOrder();
    const idx = flatOrder.findIndex((x) => x.secId === sec.id && x.topicId === topic.id);
    const prevItem = idx > 0 ? flatOrder[idx - 1] : null;
    const nextItem = idx >= 0 && idx < flatOrder.length - 1 ? flatOrder[idx + 1] : null;

    let bodyHtml = '';
    if (topic.isMythIndex) {
      bodyHtml = renderMythIndex();
    } else {
      if (topic.charts && topic.charts.length > 0) {
        bodyHtml += `
          <section class="block">
            <h2 class="block-heading">핵심 논문 · 통계로 보는 근거</h2>
            <div class="chart-list">
              ${topic.charts.map((ch) => `
                <div class="chart-card">
                  <div class="chart-title">${escapeHtml(ch.title)}</div>
                  ${ch.caption ? `<p class="chart-caption">${escapeHtml(ch.caption)}</p>` : ''}
                  <div class="chart-groups">
                    ${(ch.groups || []).map((g) => `
                      <div class="chart-group">
                        <div class="chart-group-label">${escapeHtml(g.label)}</div>
                        ${(g.bars || []).map((b) => {
                          const pct = Math.max(4, Math.min(100, Math.round((Number(b.value) / (ch.max || 100)) * 100)));
                          return `
                            <div class="chart-bar-row">
                              <div class="chart-bar-meta">
                                <span class="chart-bar-name">${escapeHtml(b.name)}</span>
                                <strong class="chart-bar-val is-${escapeHtml(b.tone || 'ok')}">${escapeHtml(b.display)}</strong>
                              </div>
                              <div class="chart-track">
                                <div class="chart-fill is-${escapeHtml(b.tone || 'ok')}" style="width:${pct}%"></div>
                              </div>
                            </div>
                          `;
                        }).join('')}
                      </div>
                    `).join('')}
                  </div>
                  ${ch.footnote ? `<div class="chart-footnote">${escapeHtml(ch.footnote)}</div>` : ''}
                  ${ch.source ? `<div class="chart-source">출처: ${escapeHtml(ch.source)}</div>` : ''}
                </div>
              `).join('')}
            </div>
          </section>
        `;
      }

      if (topic.myths && topic.myths.length > 0) {
        bodyHtml += `
          <section class="block">
            <h2 class="block-heading">흔한 오해 vs 팩트</h2>
            <div class="myth-list">
              ${topic.myths.map((m) => `
                <div class="myth-card">
                  <div class="myth-row">
                    <span class="badge badge-myth">오해</span>
                    <span class="myth-text">${escapeHtml(m.myth)}</span>
                  </div>
                  <div class="myth-row">
                    <span class="badge badge-fact">팩트</span>
                    <span class="fact-text">${escapeHtml(m.fact)}</span>
                  </div>
                  ${m.source ? `<div class="myth-source">근거: ${escapeHtml(m.source)}</div>` : ''}
                </div>
              `).join('')}
            </div>
          </section>
        `;
      }

      if (topic.metrics && topic.metrics.length > 0) {
        bodyHtml += `
          <section class="block">
            <h2 class="block-heading">핵심 수치 · 기준</h2>
            <div class="metrics-grid">
              ${topic.metrics.map((m) => `
                <div class="metric-item">
                  <div class="metric-label">${escapeHtml(m.label)}</div>
                  <div class="metric-value">${escapeHtml(m.value)}</div>
                </div>
              `).join('')}
            </div>
          </section>
        `;
      }

      if (topic.sections && topic.sections.length > 0) {
        bodyHtml += `
          <section class="block">
            <h2 class="block-heading">실전 가이드</h2>
            ${topic.sections.map((grp) => `
              <div class="guide-group">
                <h3 class="guide-subheading">${escapeHtml(grp.heading)}</h3>
                <ul class="guide-list">
                  ${grp.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
                </ul>
              </div>
            `).join('')}
          </section>
        `;
      }

      if (topic.preview) {
        bodyHtml += `
          <section class="block">
            <div class="preview-box">
              <div class="preview-label">미리 챙겨둘 포인트</div>
              <div>${escapeHtml(topic.preview)}</div>
            </div>
          </section>
        `;
      }

      if (topic.redFlags && topic.redFlags.length > 0) {
        bodyHtml += `
          <section class="block">
            <div class="danger-box">
              <h2 class="danger-heading">바로 병원 · 진료 확인할 신호</h2>
              <ul class="danger-list">
                ${topic.redFlags.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}
              </ul>
            </div>
          </section>
        `;
      }
    }

    els.article.innerHTML = `
      <div class="article-meta-bar">
        <div class="breadcrumb">
          <button type="button" class="breadcrumb-link" data-go-home="1">← 목차</button>
          <span>${escapeHtml(sec.title)}</span>
        </div>
        <div class="article-actions">
          ${!topic.isMythIndex ? `<button type="button" id="btn-copy-summary" class="action-btn">요약 복사</button>` : ''}
          <button type="button" id="btn-copy-link" class="action-btn">링크 복사</button>
        </div>
      </div>

      <h1 class="article-title">${escapeHtml(topic.title)}</h1>

      <div class="tldr-box">
        <span class="tldr-label">핵심</span>${escapeHtml(topic.tldr)}
      </div>

      ${(() => {
        const careNote = window.CareUI ? window.CareUI.getTopicNote(sec.id, topic.id) : null;
        if (!careNote) return '';
        const label = window.CareUI.getLabel ? window.CareUI.getLabel() : '우리 가족';
        return `
          <div class="care-topic-note">
            <div class="care-topic-note-head">
              <span class="care-topic-note-label">${escapeHtml(label)} 맞춤 메모</span>
              <button type="button" class="myth-source-link" style="margin:0" data-open-family="1">기록 페이지 →</button>
            </div>
            <div>${escapeHtml(careNote)}</div>
          </div>
        `;
      })()}

      ${bodyHtml}

      <nav class="article-pager" aria-label="이전 및 다음 주제">
        ${prevItem ? `
          <button type="button" class="pager-btn prev" data-jump-sec="${escapeHtml(prevItem.secId)}" data-jump-topic="${escapeHtml(prevItem.topicId)}">
            <span class="pager-dir">← 이전 (${escapeHtml(prevItem.secShort)})</span>
            <span class="pager-title">${escapeHtml(prevItem.title)}</span>
          </button>
        ` : '<span></span>'}
        ${nextItem ? `
          <button type="button" class="pager-btn next" data-jump-sec="${escapeHtml(nextItem.secId)}" data-jump-topic="${escapeHtml(nextItem.topicId)}">
            <span class="pager-dir">다음 (${escapeHtml(nextItem.secShort)}) →</span>
            <span class="pager-title">${escapeHtml(nextItem.title)}</span>
          </button>
        ` : ''}
      </nav>

      <footer class="disclaimer">
        대한고혈압학회 · 대한지질·동맥경화학회 · 대한뇌졸중학회 · 대한노인의학회 기준을 바탕으로 정리한 가족 참고용 요약입니다.
        개별 약물 처방·용량 조절 및 응급 증상은 반드시 담당 전문의 진료를 우선합니다.
      </footer>
    `;

    const btnCopyLink = document.getElementById('btn-copy-link');
    if (btnCopyLink) btnCopyLink.addEventListener('click', () => copyText(window.location.href, '현재 주제 링크를 복사했습니다'));

    const btnCopySummary = document.getElementById('btn-copy-summary');
    if (btnCopySummary) btnCopySummary.addEventListener('click', () => copyText(buildShareSummary(sec, topic), '카톡 공유용 요약을 복사했습니다'));

    const btnToggleRead = document.getElementById('btn-toggle-read');
    if (btnToggleRead) {
      btnToggleRead.addEventListener('click', () => {
        const key = topicKey(sec.id, topic.id);
        if (state.readSet.has(key)) state.readSet.delete(key);
        else state.readSet.add(key);
        saveReadSet();
        renderSidebar();
        renderArticle(sec, topic);
      });
    }
  }

  function rerenderCurrentView() {
    renderSidebar();
    if (state.view === 'home') {
      renderHome();
    } else if (state.view === 'family') {
      if (window.CareUI) window.CareUI.renderView(els.article);
    } else {
      const sec = findSection(state.secId);
      const topic = findTopic(sec, state.topicId);
      if (sec && topic) renderArticle(sec, topic);
    }
  }

  // Search
  function getCorpus(topic) {
    const parts = [topic.title, topic.tldr];
    if (topic.charts) {
      for (const c of topic.charts) {
        parts.push(c.title, c.caption || '', c.footnote || '', c.source || '');
      }
    }
    if (topic.myths) for (const m of topic.myths) parts.push(m.myth, m.fact);
    if (topic.metrics) for (const m of topic.metrics) parts.push(m.label, m.value);
    if (topic.sections) for (const s of topic.sections) parts.push(s.heading, ...s.items);
    if (topic.preview) parts.push(topic.preview);
    if (topic.redFlags) parts.push(...topic.redFlags);
    return parts;
  }

  function highlightMatch(text, query) {
    const idx = text.toLowerCase().indexOf(query.toLowerCase());
    if (idx === -1) return escapeHtml(text.slice(0, 90));
    const start = Math.max(0, idx - 22);
    const end = Math.min(text.length, idx + query.length + 52);
    const slice = text.slice(start, end);
    const relIdx = idx - start;
    return `${start > 0 ? '…' : ''}${escapeHtml(slice.slice(0, relIdx))}<mark>${escapeHtml(slice.slice(relIdx, relIdx + query.length))}</mark>${escapeHtml(slice.slice(relIdx + query.length))}${end < text.length ? '…' : ''}`;
  }

  function renderSearch(queryRaw) {
    const query = queryRaw.trim();
    if (!query) {
      els.searchResults.hidden = true;
      els.navContainer.hidden = false;
      return;
    }
    const qLower = query.toLowerCase();
    const matches = [];
    for (const sec of getSections()) {
      for (const topic of sec.topics) {
        if (topic.isMythIndex) continue;
        const matched = getCorpus(topic).find((p) => p.toLowerCase().includes(qLower));
        if (matched) {
          matches.push({
            secId: sec.id,
            secShort: sec.shortLabel,
            topicId: topic.id,
            title: topic.title,
            snippet: matched === topic.title ? topic.tldr : matched,
            score: topic.title.toLowerCase().includes(qLower) ? 2 : 1
          });
        }
      }
    }
    matches.sort((a, b) => b.score - a.score);
    els.navContainer.hidden = true;
    els.searchResults.hidden = false;

    if (matches.length === 0) {
      els.searchResults.innerHTML = `<div class="search-meta">"${escapeHtml(query)}"에 대한 검색 결과가 없습니다.</div>`;
      return;
    }
    els.searchResults.innerHTML = `
      <div class="search-meta">검색 결과 ${matches.length}건</div>
      ${matches.map((m) => `
        <button type="button" class="search-item" data-jump-sec="${escapeHtml(m.secId)}" data-jump-topic="${escapeHtml(m.topicId)}">
          <div class="search-item-stage">${escapeHtml(m.secShort)}</div>
          <div class="search-item-title">${highlightMatch(m.title, query)}</div>
          <div class="search-item-snippet">${highlightMatch(m.snippet, query)}</div>
        </button>
      `).join('')}
    `;
  }

  function clearSearch() {
    els.searchInput.value = '';
    els.searchResults.hidden = true;
    els.navContainer.hidden = false;
  }

  function openDrawer(focusSearch = false) {
    els.sidebar.classList.add('open');
    els.backdrop.hidden = false;
    if (focusSearch) setTimeout(() => els.searchInput.focus(), 120);
  }

  function closeDrawer() {
    els.sidebar.classList.remove('open');
    els.backdrop.hidden = true;
  }

  // Events
  if (els.fontToggleBtn) els.fontToggleBtn.addEventListener('click', toggleLargeFont);
  if (els.mobileFontBtn) els.mobileFontBtn.addEventListener('click', toggleLargeFont);
  if (els.careNavBtn) els.careNavBtn.addEventListener('click', () => navigateFamily());

  els.sectionList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sec]');
    if (!btn) return;
    const sec = findSection(btn.dataset.sec);
    if (sec && sec.topics[0]) {
      navigate(sec.id, sec.topics[0].id, { keepDrawerOpen: window.innerWidth <= 860 });
    }
  });

  els.topicList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-topic]');
    if (!btn) return;
    navigate(btn.dataset.sec, btn.dataset.topic);
  });

  els.searchResults.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump-sec]');
    if (!btn) return;
    clearSearch();
    navigate(btn.dataset.jumpSec, btn.dataset.jumpTopic);
  });

  els.article.addEventListener('click', (e) => {
    if (e.target.closest('[data-go-home]')) {
      navigateHome();
      return;
    }
    if (e.target.closest('[data-open-family]')) {
      navigateFamily();
      return;
    }
    const jumpBtn = e.target.closest('[data-jump-sec]');
    if (jumpBtn) {
      navigate(jumpBtn.dataset.jumpSec, jumpBtn.dataset.jumpTopic);
      return;
    }
    const filterBtn = e.target.closest('[data-myth-filter]');
    if (filterBtn) {
      state.mythFilter = filterBtn.dataset.mythFilter;
      const sec = findSection(state.secId);
      const topic = findTopic(sec, state.topicId);
      renderArticle(sec, topic);
    }
  });

  els.searchInput.addEventListener('input', (e) => renderSearch(e.target.value));
  els.menuToggle.addEventListener('click', () => openDrawer(false));
  els.menuClose.addEventListener('click', closeDrawer);
  els.backdrop.addEventListener('click', closeDrawer);
  els.mobileSearchBtn.addEventListener('click', () => openDrawer(true));

  window.addEventListener('hashchange', () => {
    const { secId, topicId } = parseHash();
    navigate(secId, topicId, { skipHash: true });
  });

  document.addEventListener('keydown', (e) => {
    const inInput = document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA');
    if (e.key === '/' && !inInput) {
      e.preventDefault();
      if (window.innerWidth <= 860) openDrawer(true);
      else els.searchInput.focus();
      return;
    }
    if (e.key === 'Escape') {
      if (els.searchInput.value) {
        clearSearch();
        els.searchInput.blur();
      } else {
        closeDrawer();
      }
      return;
    }
    if (!inInput && state.view === 'topic' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const flat = getFlatTopicOrder();
      const idx = flat.findIndex((x) => x.secId === state.secId && x.topicId === state.topicId);
      if (e.key === 'ArrowLeft' && idx > 0) navigate(flat[idx - 1].secId, flat[idx - 1].topicId);
      else if (e.key === 'ArrowRight' && idx >= 0 && idx < flat.length - 1) navigate(flat[idx + 1].secId, flat[idx + 1].topicId);
    }
  });

  // Init
  applyFontSize();
  const initial = parseHash();
  navigate(initial.secId, initial.topicId, { skipHash: !window.location.hash });

  if (window.CareUI) {
    window.CareUI.init({
      onStateChange: rerenderCurrentView,
      onJumpTopic(secId, topicId) {
        navigate(secId, topicId);
      },
      showToast,
      copyText
    });
  }
})();
