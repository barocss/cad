# Suite 05 — 어셈블리 · `.bcad` 컨테이너 · STEP/DXF 교환 (`TC-ENG-05`)

> 실행 명령: `pnpm qa:engine --suite=05`

| TC ID | 검증 시나리오 | 핵심 입력 / 체인 | 합격 기준 (Oracle) | 연관 이슈 |
| --- | --- | --- | --- | --- |
| **TC-ENG-05-01** | 어셈블리 메이트 자유도(DOF) 수렴 검증 | 2-파트 어셈블리: 무구속(`6 DOF`) → `coincident` (`< 6 DOF`) → `rigid` (`0 DOF`) | 단계별 `degreesOfFreedom` 정확히 감소 및 `solved` 상태 일관 | `studio#579` |
| **TC-ENG-05-02** | 어셈블리 간섭 판정: 클리어 / 접촉 / 압입 / 충돌 | 2개 박스 간격 `+5 mm`(clear), `0 mm`(contact), `-0.03 mm`(press-fit), `-2 mm`(collision) | 4가지 분류 100% 정확 판별, 자기 간섭 쌍 `0` | `studio#662` |
| **TC-ENG-05-03** | 커스텀 `outputs` 키 문서 `.bcad` 임베디드 캐시 저장→재오픈 | `outputs: { base_link: ..., link1: ... }` 문서 + `cachedBodies`로 `encodeStudioFile` → `readStudioFileWithCache` | **`CONTAINER_DAMAGED` 없이 저장 성공**, 재오픈 시 `cachedBodies.length` 100% 캐시 히트 | `studio#560` |
| **TC-ENG-05-04** | STEP AP214/AP242 내보내기 → 재가져오기 라운드트립 | `Bracket-01` + 다중 바디(2개 솔리드) STEP 쓰기 → 파싱 → 솔리드 평가 | 솔리드 개수 일치, 각 바디 체적 오차 `<= 1%` | `INV-5` |
| **TC-ENG-05-05** | STL 바이너리 내보내기 → 수밀성 검증 | `Bracket-01` 바이너리 STL 생성 | 헤더·삼각형 수 일치(`84 + 50*N`), 유한 법선/정점 | `INV-5` |
| **TC-ENG-05-06** | 판금 전개도 DXF(2000/R12, default/shop/cut-only) 라운드트립 | 90° 플랜지 판금 전개도 → 3가지 DXF 프로파일 출력 | 비어 있지 않은 유효 DXF 섹션(`ENTITIES`, `EOF`), 레이어 분리 일치 | `TC-04-04` |
| **TC-ENG-05-07** | 공면 반높이 어셈블리 간섭 정밀 체적 `2,000 mm³` 검증 | 공면 `20×20×10` 2개 박스 X축 `10 mm` 중첩 → `solveAssembly` + `checkAssemblyInterference(computeExactVolume: true)` | `hasCollision === true`, `interferenceVolumeMm3 = 2000 ± 1e-6` | `#4212` |
