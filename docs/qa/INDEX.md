# BaroCSS CAD Engine — Deep QA 마스터 카탈로그 (`docs/qa/`)

> **대상 패키지**: `@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-sheet`, `@barocss/cad-parts`, `@barocss/cad-frames`, `@barocss/cad-interop`, `@barocss/cad-projection`
> **실행 진입점**: `pnpm qa:engine` (`node scripts/qa-engine.mjs [--suite=01..06] [--json] [--strict]`)
> **연동 카탈로그**: Studio UI/UX & 브라우저 QA 및 `Round E (TC-ENG-01~12)` 요약은 [`barocss/cad-studio/docs/qa/INDEX.md`](https://github.com/barocss/cad-studio/blob/main/docs/qa/INDEX.md) 및 [`suites/07-cad-engine-headless.md`](https://github.com/barocss/cad-studio/blob/main/docs/qa/suites/07-cad-engine-headless.md) 참조

본 카탈로그는 BaroCSS CAD **커널 및 모델 엔진의 연산 품질 자체**를 수학적 불변량(Invariant), 복합 피처 체이닝, 곡면/NURBS 극한, 판금·플라스틱 제조 피처, 어셈블리·저장 컨테이너·교환 라운드트립, 결정적 시드 퍼징으로 검증하는 **실행 가능한(Executable) 엔진 심화 QA 기준서**입니다.

모든 에이전트(Codex, Claude, Gemini, Antigravity)는 새 커널 기능을 개발하거나 Studio QA에서 올라온 커널 기인 이슈를 수정할 때 본 카탈로그의 TC와 `pnpm qa:engine` 스코어카드를 공통 기준으로 사용합니다.

---

## 1. Kernel Invariant Oracle (모든 연산 결과 자동 판정 기준)

엔진 QA는 단순히 "예외 없이 완료됨"을 통과로 인정하지 않습니다. 모든 솔리드/곡면/전개도/파일 결과는 아래 **6대 불변량 오라클**을 통과해야 합니다.

| 불변량 | 검증 항목 | 합격 기준 | 주요 적발 결함 유형 |
| --- | --- | --- | --- |
| **INV-1 위상 수밀성** | 닫힌 솔리드 메시의 엣지 공유도(정점 용접 후) | `boundaryEdges === 0`, `nonManifoldEdges === 0`, `triangles >= 4` | 열린 구멍, 뒤집힌 심(seam), 비다양체 핀/플랩 |
| **INV-2 기하 건전성** | 정점 유한성·퇴화 삼각형·부호 있는 체적(Signed Volume) | `nanVertices === 0`, `signedVolume > 0`, B-Rep `body.volume`과 상대 오차 `<= 2%` | 뒤집힌 법선, 내부 공동 누락, 부피 소실 |
| **INV-3 바운딩 이탈(스파이크/플랩)** | 결과 정점의 기대 외곽 엔벨로프 초과 여부 | 기대 `[min - tol, max + tol]` 이탈 정점 `0개` | `#4198` 둥근 사각형 상단 모따기 시 하단 핀/플랩 돌출 |
| **INV-4 미분·곡면 연속성** | NURBS/곡면/전개도 평가 시 미분 가능성 및 루프 자기교차 | `C0` 매듭 미분 오류 `0`, 자기교차 루프 `0`, 열린 곡면 면적 `> 0` | `#4197` `C0 interior knot` 전개도 차단, `#4196` Vent 루프 교차 |
| **INV-5 교환·저장 무손실** | STEP AP214/AP242 · DXF · `.bcad` 캐시 저장→재오픈 라운드트립 | 솔리드 수 일치, 부피 오차 `<= 1%`, `.bcad` 캐시 히트 `100%` | `#560` `.bcad` `CONTAINER_DAMAGED` 캐시 불일치 |
| **INV-6 성능·삼각형·면 예산** | 단일 연산 벽시계 시간(`wallMs`), 메시 폭증(`maxTris`), B-Rep 면 폭증(`maxFaces` + `checkBrep`) | 케이스별 `wallMs <= budgetMs`, `triangles <= maxTris`, `brep.faces.length <= maxFaces` | `#582` 다이아몬드 널링 CPU 블로킹/폭증, `#5452` `thickenSolid` 해석 원통면 패싯 폭증 |

---

## 2. 6대 엔진 심화 QA 스위트 요약 (`50`개 정형 TC + 40-Seed 퍼저)

| Suite | 문서 | 검증 도메인 | 핵심 연계 이슈 | TC 수 |
| --- | --- | --- | --- | --- |
| **Suite 01** | [`suites/01-solid-boolean-chaining.md`](./suites/01-solid-boolean-chaining.md) | **복합 솔리드 & 불리언 체이닝**: 둥근 사각형/호/슬롯 돌출, 포켓 바닥 재돌출, 쉘+불리언, 미러/패턴, 분리/접선 불리언 가드, Steinmetz 2·3원기둥 정밀 오라클 | `#649`, `#4163`, `#4169`, `#4192`, `#4200`, `#5454` | **10** |
| **Suite 02** | [`suites/02-fillet-chamfer-direct-edit.md`](./suites/02-fillet-chamfer-direct-edit.md) | **필렛·모따기·직접 편집 극한**: 둥근 사각형 상단 모따기 스파이크 검증, 다중 엣지 탄젠트 필렛, 홀 내면 `offset-face` 정/역방향, 롤백·재편집 안정성, 메시 할로우 | `#4198`, `#550`, `#666`, `#4185` | **8** |
| **Suite 03** | [`suites/03-surface-nurbs-sew.md`](./suites/03-surface-nurbs-sew.md) | **곡면 · NURBS · 봉합(Sew)**: 오프셋 서피스→두께 주기(`maxFaces` 예산 포함), 구멍 솔리드 Unstitch→Sew 복원, 비평면 패치, 오픈 서피스 트림/연장, 다중 단면 로프트·스윕 | `#4158`, `#4159`, `#4176`, `#5454` | **7** |
| **Suite 04** | [`suites/04-sheet-plastic-manufacturing.md`](./suites/04-sheet-plastic-manufacturing.md) | **판금 · 플라스틱 · 제조 피처**: `sheet-plate` + 플랜지 + 루버 + 전개도 + DXF, `offset→thicken→sheet-convert→flange→flat`, 구멍 있는 면 Vent, 보스/리브/스냅핏/텍스트 릴리프, 널링 성능, 절곡 가드 | `#4197`, `#4196`, `#4251`, `#696`, `#673`, `#582`, `#513` | **10** |
| **Suite 05** | [`suites/05-assembly-container-interop.md`](./suites/05-assembly-container-interop.md) | **어셈블리 · `.bcad` 컨테이너 · STEP/DXF 교환**: 다중 메이트 DOF 수렴, 의도적 압입 vs 충돌 간섭(공면 반높이 `2,000 mm³` 포함), 커스텀 `outputs` 문서 `.bcad` 캐시 라운드트립, STEP/DXF 왕복 | `#560`, `#579`, `#4189`, `#4212` | **7** |
| **Suite 06** | [`suites/06-seeded-fuzz-and-perf.md`](./suites/06-seeded-fuzz-and-perf.md) | **결정적 시드 퍼징, 파사드 패리티 & 성능 게이트**: 40-seed 퍼징, `KernelPart↔StudioPart` 파사드 동등성, 144셀 고종수 패턴 성능 & STEP AP242 294면 왕복 게이트 | `#582`, `#5452`, `#5454` | **8** |
| **합계** | **6 Suites + `scripts/qa-engine.mjs`** | **전 커널 연산 파이프라인 결정적 자동 검증** | **Tier 1 전수 방어** | **50 TCs** |

---

## 3. 실행 방법 및 기존 커널 게이트 연계

```bash
# 1. 전체 6개 엔진 심화 QA 스위트 실행 (스코어카드 출력)
pnpm qa:engine

# 2. 특정 스위트만 빠르게 실행 (01 ~ 06)
pnpm qa:engine --suite=02
pnpm qa:engine --suite=04

# 3. CI / 에이전트용 JSON 리포트 출력 및 실패 시 exit 1
pnpm qa:engine --json --strict

# 4. 기존 커널 게이트와 병행 실행
pnpm check:antipatterns
pnpm check:kernel-invariants
pnpm test:stress
pnpm fuzz:kernel
```

---

## 4. Living Growth Rule (커널 이슈 → 엔진 QA TC 자동 편입 규칙)

1. **재현 케이스 선등록**: `barocss/cad` 또는 `barocss/cad-studio`에서 엔진 연산 결함(B-Rep 오류, 스파이크, `C0` 미분 실패, 자기교차 루프, 성능 폭증, 라운드트립 손상)이 발견되면 수정 전에 먼저 해당 Suite 문서와 `scripts/qa-engine.mjs`에 `TC-ENG-XX-NN` 케이스를 추가해 **실패(RED)를 결정적으로 재현**합니다.
2. **오라클 기준 통과 확인**: 커널 수정 후 `pnpm qa:engine --strict` + `pnpm check:antipatterns` + 관련 패키지 단위 테스트가 모두 **GREEN**이어야 머지합니다.
3. **제로 서드파티 상표권 위생**: 문서·테스트·주석 어디에도 타사 상표명을 포함하지 않습니다.

---

## 5. 타 에이전트용 엔진 심화 QA 실행 프롬프트 (복사-붙여넣기용)

```markdown
당신은 BaroCSS CAD 커널 시니어 QA·기하 알고리즘 엔지니어입니다.
1. `barocss/cad` 저장소의 `docs/qa/INDEX.md`와 `docs/qa/suites/*.md`를 읽으세요.
2. `pnpm qa:engine`을 실행해 현재 6개 스위트(44 TCs)의 실시간 스코어카드(PASS / FAIL / WARN 및 불변량 위반 수치)를 확보하세요.
3. FAIL 항목 중 가장 치명적인 커널 결함(위상 깨짐, 스파이크/플랩, C0 미분 오류, 자기교차 루프, 저장 손상)부터 근본 원인을 분석하고, 단위 테스트 + `pnpm qa:engine` 통과 + `pnpm check:antipatterns` 통과까지 검증한 뒤 PR로 제출하세요.
4. 새 커널 버그를 발견하면 반드시 해당 Suite 문서와 `scripts/qa-engine.mjs`에 `TC-ENG-XX-NN` 회귀 케이스를 추가해 모든 에이전트가 공유할 수 있게 유지하세요.
```
