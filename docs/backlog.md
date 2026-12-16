# Backlog

## General

- 실제 Tauri 앱에서 기존 파일 저장·이름 변경 시 본문과 앱 형식 문서의 `updated` 값만 바뀌고 외부 frontmatter는 그대로인지 git diff로 확인 — ae55444는 mock 기반 자동 테스트만 통과 · from: discovered
- 목록 안 Tab/Shift+Tab으로 하위 항목까지 함께 들여쓰기·내어쓰기, 체크박스 토글 — 기존 Markdown 편집 개선의 첫 단계, 한 번의 Undo로 복구 · from: discovered
- 서식 단축키(굵게·기울임·인라인 코드·취소선, 여러 줄을 제목·인용·목록으로) — ⌘1·⌘2·⌘F와 겹치지 않게, ⌘K는 중복 배정 금지 · from: discovered
- 제목 단위 블록 이동 — 목록 자식·표·코드·Mermaid 블록을 쪼개지 않고, 기존 한 줄 이동 유지 · from: discovered
- 제목 접기 — 찾기 결과가 접힌 영역에 있으면 펼치고, 접힘 상태는 파일에 쓰지 않음 · from: discovered
- 현재 문서 찾아 바꾸기 — 기존 ⌘F 찾기 확장, 선택 영역 한정, 한 번의 Undo · from: discovered
- 기술 문서 편집 보조(코드 펜스 자동 닫기, Mermaid 템플릿, 표 셀 이동·행 추가) — 각각 작게 나눠 구현 · from: discovered
- 같은 루트 파일 상대 링크 삽입, Human 이미지 붙여넣기 — AI의 파일 생성 범위는 넓히지 않음 · from: discovered
- 헤더 없는 문서 맨 앞에 입력한 YAML 블록이 다시 열 때 frontmatter로 숨겨짐 — 외부 frontmatter 표시·편집 방식과 함께 결정 · from: discovered
- Rust 미리보기가 YAML mapping이 아닌 `---` 블록도 frontmatter로 건너뜀 — 편집기 경계와 맞추려면 YAML 판정 필요(의존성 검토) · from: discovered
