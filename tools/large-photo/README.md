# 화면 없는 제품 Worker 회귀

`product-worker-sequence.mjs`는 실제 `LightcraftClient`와 `lightcraftLabWorker.ts`, 고정 제품 WASM을 Node Worker에서 실행한다. 브라우저·Windows 앱을 열거나 자동 저장 작업에 접근하지 않는다. 기존 직접 WASM 실험과 달리 제품 client의 사진 교체·요청 취소 경계를 사용한다.

```powershell
node --experimental-strip-types tools/large-photo/product-worker-sequence.mjs job.json work/new-sequence-result
```

출력 디렉터리는 아직 없어야 한다. 원본·코드·WASM 해시는 실행 전후 확인하고 결과는 새 파일로만 기록한다. 제품과 같은 입력 20MiB·정밀 엔진 12MP 한도를 적용한다. 검증 프로세스 RSS 1.5GiB·전체 10분 및 제품 요청별 60초 한도를 넘으면 작업을 종료한다. 원본과 완성 이미지의 픽셀을 결과 JSON에 내장하지 않는다.

작업 JSON의 형식:

```json
{
  "wasmSha256": "고정 제품 WASM의 SHA-256",
  "sources": [{ "id": "photo-a", "path": "원본의 로컬 경로", "sha256": "원본 SHA-256" }],
  "steps": [{
    "source": "photo-a",
    "settings": { "format": "photoframe-lightcraft", "version": 1, "revision": "고정 엔진 리비전", "process": 2, "controls": {} },
    "kind": "preview",
    "maxEdge": 8192,
    "releaseAfter": true
  }]
}
```

- `kind`와 `encoding`은 실제 제품 프로토콜을 따른다. 사진 파일 출력은 `kind: "encoded"`, `encoding: {"format": "png16"}` 등을 사용하고 `maxEdge`는 생략한다.
- `releaseAfter`는 매 단계 명시한다. 원배율 또는 별도 출력 완료 뒤 종료를 재현할 때 `true`, 같은 사진 미리보기 재사용을 확인할 때 `false`다. 사진 키가 바뀔 때의 종료는 제품 client가 수행한다.
- `expected`에 `{width, height, bytes, sha256}`을 지정하면 과거 출력과 일치해야 한다. 같은 설정의 반복 결과도 처음 결과와 비교한다. 알려진 참조가 없으면 반복 결정성만 확인한 것이며 독립적인 품질 판정이 아니다.
- `result.json`은 단계별 시간·WASM 용량·RSS·출력 해시와 Worker 생성/종료 수를 기록한다. 실패는 `failure.json`과 표준 오류로 남고 비정상 종료 코드를 반환한다.

**한계:** 프레임 합성·실제 `NativePhotoRenderer`·IndexedDB·WebView2·설치 UI는 실행하지 않는다. 단계의 `releaseAfter`는 호출부의 수명을 명시적으로 재현하는 검증 설정이다. RSS에는 Node와 TypeScript 로더가 포함되고 WASM 용량은 살아 있는 할당량이 아니다. 생성한 모든 Worker의 종료는 마지막 정리에서 기다리며 단계 사이에 강제 GC·대기·메모리 trim을 넣지 않는다. 이 도구의 결과를 설치 앱 메모리 개선량으로 표시하지 않는다.
