# Parent Care Handbook (60s+)

60대 부모님 건강 관리 및 가족 돌봄 요약 웹앱 (정적 HTML/CSS/JS, 빌드 도구 없음).

- 개발·디자인 원칙: [DESIGN_PRINCIPLES.md](./DESIGN_PRINCIPLES.md)
- 에이전트 지침: [AGENTS.md](./AGENTS.md)

## 구조
- `index.html`, `styles.css`, `app.js` — 메인 목차/핸드북 UI, `가+` 큰 글씨 토글, 검색 및 라우팅
- `data/sec-*.js` — 영역별 60대 건강·돌봄 가이드 데이터
- `care-crypto.js`, `care-sync.js`, `care-ai.js`, `care-ui.js` — 가족 비공개 기록·음성 받아쓰기·AI 질문·맞춤 정리 모듈

## 로컬 실행
```bash
open index.html
```
