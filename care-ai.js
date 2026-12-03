(function () {
  'use strict';

  const MAX_RECORD_SEC = 300;

  const GEMINI_FALLBACK_MODELS = [
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash'
  ];

  function pickAudioMimeType() {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
      'audio/ogg'
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return '';
  }

  function normalizeMimeForApi(mimeType) {
    if (!mimeType) return 'audio/webm';
    return mimeType.split(';')[0].trim().toLowerCase() || 'audio/webm';
  }

  function extensionForMime(mimeType) {
    const clean = normalizeMimeForApi(mimeType);
    if (clean.includes('mp4') || clean.includes('m4a') || clean.includes('aac')) return 'm4a';
    if (clean.includes('ogg')) return 'ogg';
    if (clean.includes('wav')) return 'wav';
    return 'webm';
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || '');
        const commaIdx = res.indexOf(',');
        resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
      };
      reader.onerror = () => reject(new Error('오디오 변환에 실패했습니다.'));
      reader.readAsDataURL(blob);
    });
  }

  async function startRecording(onTick, onAutoStop) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('이 브라우저는 마이크 녹음을 지원하지 않습니다 (HTTPS 환경 필요).');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = pickAudioMimeType();
    const options = mimeType ? { mimeType } : undefined;
    const recorder = new MediaRecorder(stream, options);
    const chunks = [];
    let seconds = 0;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const timer = setInterval(() => {
      seconds += 1;
      if (onTick) onTick(seconds);
      if (seconds >= MAX_RECORD_SEC && onAutoStop) onAutoStop();
    }, 1000);

    recorder.start();

    function cleanup() {
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
    }

    return {
      stop() {
        return new Promise((resolve, reject) => {
          recorder.onstop = () => {
            cleanup();
            const finalMime = recorder.mimeType || mimeType || 'audio/webm';
            resolve({ blob: new Blob(chunks, { type: finalMime }), mimeType: finalMime, durationSec: seconds });
          };
          recorder.onerror = (err) => {
            cleanup();
            reject(err.error || new Error('녹음 중 오류가 발생했습니다.'));
          };
          if (recorder.state !== 'inactive') {
            recorder.stop();
          } else {
            cleanup();
            resolve({ blob: new Blob(chunks), mimeType: mimeType || 'audio/webm', durationSec: seconds });
          }
        });
      },
      cancel() {
        recorder.onstop = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
        cleanup();
      }
    };
  }

  async function callGeminiWithFallback(apiKey, preferredModel, bodyObj) {
    const modelsToTry = [preferredModel, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== preferredModel)].filter(Boolean);
    let lastErr = null;

    for (const model of modelsToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(bodyObj)
      });

      if (res.ok) {
        return { json: await res.json(), modelUsed: model };
      }

      const errText = await res.text().catch(() => '');
      lastErr = new Error(`Gemini API 오류 (${res.status}, ${model}): ${errText.slice(0, 180)}`);
      if (res.status !== 404) throw lastErr;
    }

    throw lastErr || new Error('사용 가능한 Gemini 모델을 찾지 못했습니다.');
  }

  function extractGeminiText(json) {
    const parts = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    if (!Array.isArray(parts)) return '';
    return parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
      .trim();
  }

  function extractGeminiUsage(json) {
    const u = json && json.usageMetadata;
    if (!u) return null;
    return {
      inputTokens: u.promptTokenCount || 0,
      outputTokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)
    };
  }

  function extractGroundingSources(json) {
    const meta = json && json.candidates && json.candidates[0] && json.candidates[0].groundingMetadata;
    const chunks = meta && Array.isArray(meta.groundingChunks) ? meta.groundingChunks : [];
    const seen = new Set();
    const sources = [];
    for (const ch of chunks) {
      const web = ch && ch.web;
      if (!web || !web.uri || seen.has(web.uri)) continue;
      seen.add(web.uri);
      let label = web.title || '';
      if (!label) {
        try {
          label = new URL(web.uri).hostname.replace(/^www\./, '');
        } catch {
          label = web.uri;
        }
      }
      sources.push({ title: label, uri: web.uri });
      if (sources.length >= 5) break;
    }
    return sources;
  }

  async function transcribeAudio(blob, mimeType, cfg) {
    if (!cfg.apiKey) throw new Error('설정에서 AI API 키를 먼저 입력해 주세요.');

    const glossary = '고혈압, 수축기혈압, 이완기혈압, 가정혈압, 백의고혈압, 콜레스테롤, LDL, HDL, 중성지방, 이상지질혈증, 스타틴, 혈압약, 뇌졸중, 경동맥초음파, 당화혈색소, 공복혈당, 근감소증, 단백질, 심박수, 실내자전거, 수영, 근력운동, 골밀도, 갑상선';

    if (cfg.provider === 'openai') {
      const formData = new FormData();
      formData.append('file', blob, `memo.${extensionForMime(mimeType)}`);
      formData.append('model', cfg.sttModel || 'gpt-transcribe');
      formData.append('language', 'ko');
      formData.append('prompt', `한국어 부모님 건강·간병 기록 음성 메모. 자주 나오는 단어: ${glossary}`);

      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        body: formData
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`OpenAI 받아쓰기 오류 (${res.status}): ${errText.slice(0, 180)}`);
      }
      const json = await res.json();
      return { text: (json.text || '').trim(), modelUsed: cfg.sttModel || 'gpt-transcribe' };
    }

    const base64Audio = await blobToBase64(blob);
    const cleanMime = normalizeMimeForApi(mimeType);
    const prompt = [
      '다음 한국어 건강·돌봄 음성 메모를 정확하고 자연스러운 한국어 문장으로 받아적어 주세요.',
      '규칙:',
      '1) 말한 내용·숫자(체중, 혈당, 혈압, 날짜, 약 이름, 검사 결과 등)를 빠짐없이 충실히 기록하고, 없는 내용을 추측하지 마세요.',
      '2) 단순 말버릇만 깔끔하게 정리하고 본문 텍스트만 출력하세요(머리말·설명 금지).',
      `3) 자주 등장할 수 있는 단어: ${glossary}`
    ].join('\n');

    const { json, modelUsed } = await callGeminiWithFallback(cfg.apiKey, cfg.sttModel || 'gemini-3.8-flash', {
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: cleanMime, data: base64Audio } }
          ]
        }
      ],
      generationConfig: { temperature: 0.1 }
    });

    const text = extractGeminiText(json);
    if (!text) throw new Error('음성에서 인식된 내용이 없습니다. 조금 더 크게 말씀해 주세요.');
    return { text, modelUsed, usage: extractGeminiUsage(json) };
  }

  function buildTopicCatalog(sections) {
    const list = [];
    for (const sec of sections || []) {
      for (const topic of sec.topics || []) {
        if (topic.isMythIndex) continue;
        list.push(`${sec.id}/${topic.id}: [${sec.shortLabel}] ${topic.title}`);
      }
    }
    return list;
  }

  function parseJsonSafely(rawText) {
    let cleaned = String(rawText || '').trim();
    if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    }
    try {
      return JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('AI 응답을 JSON으로 해석하지 못했습니다. 다시 시도해 주세요.');
    }
  }

  function formatNotesForPrompt(notes, limit) {
    const recent = (Array.isArray(notes) ? notes : []).slice(0, limit);
    return recent
      .slice()
      .reverse()
      .map((n) => `- [${(n.createdAt || '').slice(0, 10)} · ${n.author || '가족'}] ${n.text}`)
      .join('\n');
  }

  function formatDaysKo(days) {
    const names = ['일', '월', '화', '수', '목', '금', '토'];
    const arr = Array.isArray(days) ? days.filter((d) => d >= 0 && d <= 6) : [];
    if (arr.length === 0) return '자유';
    if (arr.length === 7) return '매일';
    const order = [1, 2, 3, 4, 5, 6, 0];
    return order.filter((d) => arr.includes(d)).map((d) => names[d]).join('·');
  }

  function formatWorkoutsForPrompt(workouts, limit) {
    const w = workouts || {};
    const routines = Array.isArray(w.routines) ? w.routines : [];
    const logs = Array.isArray(w.logs) ? w.logs : [];
    if (routines.length === 0 && logs.length === 0) return '(운동 루틴/기록 없음)';

    const lines = [];
    if (routines.length > 0) {
      lines.push('등록 루틴:');
      for (const r of routines) {
        const parts = [r.name || '운동', formatDaysKo(r.days)];
        if (r.target) parts.push(`목표: ${r.target}`);
        lines.push(`- ${parts.join(' · ')}`);
      }
    }

    if (logs.length > 0) {
      const recent = logs.slice(0, limit || 30).slice().reverse();
      lines.push(`최근 운동 기록 (총 ${logs.length}건 중 최근 ${recent.length}건):`);
      for (const l of recent) {
        const parts = [l.date || (l.createdAt || '').slice(0, 10), l.name || '운동'];
        if (l.minutes) parts.push(`${l.minutes}분`);
        if (l.maxHr) parts.push(`최고심박 ${l.maxHr}bpm`);
        if (l.note) parts.push(l.note);
        lines.push(`- ${parts.join(' · ')}`);
      }
    }
    return lines.join('\n');
  }

  function formatVitalsForPrompt(vitals) {
    const v = vitals || {};
    const bpLogs = Array.isArray(v.bpLogs) ? v.bpLogs : [];
    const labLogs = Array.isArray(v.labLogs) ? v.labLogs : [];
    if (bpLogs.length === 0 && labLogs.length === 0) return '(혈압·혈액검사 기록 없음)';

    const lines = [];
    if (bpLogs.length > 0) {
      const cutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
      const recent7 = bpLogs.filter((b) => (b.date || '') >= cutoff);
      if (recent7.length > 0) {
        const avgSys = Math.round(recent7.reduce((s, x) => s + Number(x.sys || 0), 0) / recent7.length);
        const avgDia = Math.round(recent7.reduce((s, x) => s + Number(x.dia || 0), 0) / recent7.length);
        lines.push(`최근 7일 가정혈압 평균 (${recent7.length}회): ${avgSys}/${avgDia} mmHg`);
      }
      const latest20 = bpLogs.slice(0, 20).slice().reverse();
      lines.push(`최근 혈압 기록 (${latest20.length}건):`);
      for (const b of latest20) {
        const slotKo = b.slot === 'morning' ? '아침' : b.slot === 'evening' ? '저녁' : '기타';
        const parts = [`${b.date} ${slotKo}`, `${b.sys}/${b.dia}`];
        if (b.pulse) parts.push(`맥박 ${b.pulse}`);
        if (b.note) parts.push(b.note);
        lines.push(`- ${parts.join(' · ')}`);
      }
    }

    if (labLogs.length > 0) {
      const latest5 = labLogs.slice(0, 5).slice().reverse();
      lines.push(`혈액검사·체중 추이 (${latest5.length}건):`);
      for (const l of latest5) {
        const parts = [l.date || '날짜미상'];
        if (l.ldl != null) parts.push(`LDL ${l.ldl}`);
        if (l.totalChol != null) parts.push(`총콜 ${l.totalChol}`);
        if (l.hdl != null) parts.push(`HDL ${l.hdl}`);
        if (l.tg != null) parts.push(`중성지방 ${l.tg}`);
        if (l.glucose != null) parts.push(`공복혈당 ${l.glucose}`);
        if (l.hba1c != null) parts.push(`HbA1c ${l.hba1c}%`);
        if (l.weight != null) parts.push(`체중 ${l.weight}kg`);
        if (l.note) parts.push(l.note);
        lines.push(`- ${parts.join(' · ')}`);
      }
    }

    return lines.join('\n');
  }

  async function synthesizeCareGuide(careData, allSections, cfg) {
    if (!cfg.apiKey) throw new Error('설정에서 AI API 키를 먼저 입력해 주세요.');

    const todayStr = new Date().toISOString().slice(0, 10);
    const p = (careData && careData.profile) || {};
    const label = p.label || '어머니';
    const allNotes = Array.isArray(careData.notes) ? careData.notes : [];
    const formattedNotes = formatNotesForPrompt(allNotes, 80);
    const formattedWorkouts = formatWorkoutsForPrompt(careData && careData.workouts, 30);
    const formattedVitals = formatVitalsForPrompt(careData && careData.vitals);
    const catalog = buildTopicCatalog(allSections).join('\n');

    const prompt = `당신은 대한고혈압학회, 대한지질·동맥경화학회, 대한뇌졸중학회, 대한노인의학회 기준을 바탕으로 한국에 계신 60대 부모님의 심뇌혈관(혈압·LDL) 예방과 건강 관리를 실용적이고 간결하게 정리하는 에이전트입니다.

[오늘 날짜] ${todayStr}
[기본 프로필]
- 대상: ${label} (${p.ageInfo || '60대'})
- 건강/검사/복용약 메모: ${p.healthBasics || '없음'}
- 돌봄/생활 환경: ${p.careContext || '없음'}

[가정혈압 & 혈액검사 수치]
${formattedVitals}

[운동 루틴 & 최근 운동 기록]
${formattedWorkouts}

[가족 누적 기록 (총 ${allNotes.length}건 중 최근 80건, 오래된 순)]
${formattedNotes || '(아직 기록 없음 — 기본 프로필을 바탕으로 지금 챙길 핵심을 정리해 주세요.)'}

[일반 핸드북 주제 키 목록]
${catalog}

[작성 원칙 — 매우 중요]
1. **자세하되 최대한 짧고 간결하고 밀도 있게** 작성하세요. 가족이 이미 아는 상태의 단순 반복, 미사여구, 긴 위로 서론 금지.
2. **내용 중복 금지**: \`upcoming\`(곧 챙길 일정·검사·병원 질문)과 \`actionPoints\`(지금 바로 실천할 맞춤 포인트)에 같은 내용을 중복해 쓰지 마세요.
3. 60대 본인과 가족이 쉽게 읽을 수 있도록 쉬운 한국어와 구체적 수치·행동 중심으로 쓰세요.
4. \`topicNotes\`에는 위 [일반 핸드북 주제 키 목록]에 **정확히 존재하는 키**만 사용해, 기록과 직접 관련된 2~6개 주제에만 1문장짜리 맞춤 메모를 붙이세요.
5. \`relatedTopic\`도 위 키 목록 중 정확히 일치하는 키(없으면 null)를 넣으세요.

[출력 JSON 스키마 (순수 JSON만 출력)]
{
  "upcoming": [
    {
      "timing": "예: 이번 주 / 다음 내과 방문 / 1년 추적",
      "title": "곧 챙길 일정·검사·질문 제목 (15자 내외)",
      "detail": "구체적으로 준비하거나 의사에게 물어볼 내용 1~2문장",
      "relatedTopic": "vascular/bp-and-meds 또는 null"
    }
  ],
  "actionPoints": [
    {
      "title": "맞춤 실천 포인트 제목 (15자 내외)",
      "detail": "기록을 반영한 구체적 식사·운동·휴식 행동 1~2문장",
      "relatedTopic": "vascular/ldl-cholesterol 또는 null"
    }
  ],
  "topicNotes": {
    "sectionId/topicId": "해당 일반 주제 상단에 보여줄 가족 맞춤 1문장 메모"
  },
  "profileSummary": "내부 장기 기억용 1~2문장 압축 메모 (화면 미표시)"
}`;

    if (cfg.provider === 'openai') {
      const model = cfg.agentModel || 'gpt-4.1-mini';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: '당신은 한국 60대 건강·돌봄 가이드라인 기반의 간결한 정리 에이전트입니다. 유효한 JSON만 반환합니다.' },
            { role: 'user', content: prompt }
          ]
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`OpenAI 정리 오류 (${res.status}): ${errText.slice(0, 180)}`);
      }
      const json = await res.json();
      const content = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      const parsed = parseJsonSafely(content);
      const usage = json.usage
        ? { inputTokens: json.usage.prompt_tokens || 0, outputTokens: json.usage.completion_tokens || 0 }
        : null;
      return { synthesis: normalizeSynthesis(parsed, allNotes.length, model, usage), usage, modelUsed: model };
    }

    const { json, modelUsed } = await callGeminiWithFallback(cfg.apiKey, cfg.agentModel || 'gemini-3.8-flash', {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        responseMimeType: 'application/json'
      }
    });

    const rawText = extractGeminiText(json);
    const parsed = parseJsonSafely(rawText);
    const usage = extractGeminiUsage(json);
    return { synthesis: normalizeSynthesis(parsed, allNotes.length, modelUsed, usage), usage, modelUsed };
  }

  function normalizeSynthesis(parsed, noteCount, modelUsed, usage) {
    return {
      generatedAt: new Date().toISOString(),
      noteCountAtGeneration: noteCount,
      modelUsed: modelUsed || '',
      usage: usage || null,
      profileSummary: typeof parsed.profileSummary === 'string' ? parsed.profileSummary : '',
      upcoming: Array.isArray(parsed.upcoming) ? parsed.upcoming : [],
      actionPoints: Array.isArray(parsed.actionPoints) ? parsed.actionPoints : [],
      topicNotes: parsed.topicNotes && typeof parsed.topicNotes === 'object' ? parsed.topicNotes : {}
    };
  }

  async function askCareQuestion(question, careData, cfg, opts = {}) {
    if (!cfg.apiKey) throw new Error('설정에서 AI API 키를 먼저 입력해 주세요.');
    const q = String(question || '').trim();
    if (!q) throw new Error('질문을 입력해 주세요.');

    const todayStr = new Date().toISOString().slice(0, 10);
    const p = (careData && careData.profile) || {};
    const formattedNotes = formatNotesForPrompt(careData && careData.notes, 50);
    const formattedWorkouts = formatWorkoutsForPrompt(careData && careData.workouts, 20);
    const formattedVitals = formatVitalsForPrompt(careData && careData.vitals);

    const prompt = `당신은 대한고혈압학회, 대한지질·동맥경화학회, 대한뇌졸중학회, 대한노인의학회 기준을 최우선으로 참고해 한국에 계신 60대 부모님 건강 질문에 답하는 AI입니다.
의학적 기준이 명확한 내용(혈압·LDL·약물·응급)은 공신력 있는 의학 지침을 최우선으로 하고, 일상적인 식단·운동 요령은 현실적인 실전 노하우도 균형 있게 참고하세요.

[오늘 날짜] ${todayStr}
[기본 프로필]
- 대상: ${p.label || '어머니'} (${p.ageInfo || '60대'})
- 건강/검사/복용약: ${p.healthBasics || '없음'}
- 돌봄/생활 환경: ${p.careContext || '없음'}

[가정혈압 & 혈액검사 수치]
${formattedVitals}

[운동 루틴 & 최근 운동 기록]
${formattedWorkouts}

[가족 누적 기록 (최근 50건, 오래된 순)]
${formattedNotes || '(기록 없음)'}

[가족 질문]
${q}

[답변 형식 — 반드시 짧고 쉽게]
1. **결론 먼저 (1~2문장)**: 핵심 판단을 바로 답하세요.
2. **이유 & 바로 해볼 것 (짧은 불릿 3~4개)**: 구체적인 수치·음식·동작·기관 중심으로 쓰세요.
3. **병원 확인 기준 (해당 시 1문장)**: 진료가 필요한 경고 신호가 있을 때만 짧게 적으세요.
- 인사말·긴 서론 금지. 전체 10~15줄 이내로 간결하게 쓰세요.`;

    if (cfg.provider === 'openai') {
      const model = cfg.agentModel || 'gpt-4.1-mini';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_tokens: 1000,
          messages: [
            { role: 'system', content: '당신은 한국 60대 건강·노인의학·돌봄 기준에 기반한 간결한 한국어 도우미입니다.' },
            { role: 'user', content: prompt }
          ]
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`OpenAI 질문 오류 (${res.status}): ${errText.slice(0, 180)}`);
      }
      const json = await res.json();
      const text = (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content || '').trim();
      const usage = json.usage
        ? { inputTokens: json.usage.prompt_tokens || 0, outputTokens: json.usage.completion_tokens || 0 }
        : null;
      return { text, sources: [], usedSearch: false, modelUsed: model, usage };
    }

    const useSearch = opts.useSearch !== false;
    const preferredOrder = Array.from(
      new Set(['gemini-4-hydrogen', cfg.agentModel, ...GEMINI_FALLBACK_MODELS].filter(Boolean))
    );

    async function callWithOrder(withSearchTool) {
      let lastErr = null;
      for (const model of preferredOrder) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const body = {
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 8192
          }
        };
        if (withSearchTool) {
          body.tools = [{ google_search: {} }];
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cfg.apiKey
          },
          body: JSON.stringify(body)
        });

        if (res.ok) {
          return { json: await res.json(), modelUsed: model, usedSearch: withSearchTool };
        }

        const errText = await res.text().catch(() => '');
        lastErr = new Error(`Gemini 질문 오류 (${res.status}, ${model}): ${errText.slice(0, 180)}`);
        lastErr.status = res.status;
        if (res.status !== 404) throw lastErr;
      }
      throw lastErr || new Error('사용 가능한 Gemini 모델을 찾지 못했습니다.');
    }

    let result;
    let searchFallbackNote = '';
    if (useSearch) {
      try {
        result = await callWithOrder(true);
      } catch (err) {
        if (err && (err.status === 429 || err.status === 400 || err.status === 403)) {
          result = await callWithOrder(false);
          searchFallbackNote = '현재 API 티어에서 웹 검색 미지원으로 모델 기본 지식으로 답변했습니다.';
        } else {
          throw err;
        }
      }
    } else {
      result = await callWithOrder(false);
    }

    let text = extractGeminiText(result.json);
    if (!text && result.usedSearch) {
      result = await callWithOrder(false);
      text = extractGeminiText(result.json);
    }
    if (!text) {
      const cand = result.json && result.json.candidates && result.json.candidates[0];
      const reason = (cand && cand.finishReason) || 'EMPTY';
      throw new Error(`답변을 생성하지 못했습니다 (${result.modelUsed}, ${reason}). 다시 시도해 주세요.`);
    }

    return {
      text,
      sources: result.usedSearch ? extractGroundingSources(result.json) : [],
      usedSearch: result.usedSearch,
      searchFallbackNote,
      modelUsed: result.modelUsed,
      usage: extractGeminiUsage(result.json)
    };
  }

  async function fetchAvailableModels(cfg) {
    if (!cfg.apiKey) throw new Error('먼저 API 키를 입력해 주세요.');
    if (cfg.provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${cfg.apiKey}` }
      });
      if (!res.ok) throw new Error(`OpenAI 모델 조회 실패 (${res.status})`);
      const json = await res.json();
      return (json.data || []).map((m) => m.id).filter((id) => /gpt|transcribe|whisper/i.test(id)).sort().slice(0, 25);
    }
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': cfg.apiKey }
    });
    if (!res.ok) throw new Error(`Gemini 모델 조회 실패 (${res.status})`);
    const json = await res.json();
    return (json.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((id) => /gemini/i.test(id))
      .slice(0, 25);
  }

  window.CareAI = {
    startRecording,
    transcribeAudio,
    synthesizeCareGuide,
    askCareQuestion,
    fetchAvailableModels
  };
})();
