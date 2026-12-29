# Windows native LightCraft 비교 도구

현재 브리지의 Rust `LightCraftPhoto`를 Windows x64에서 직접 호출하고, 같은 파일·레시피·최대 긴 변을 고정 제품 WASM에 전달한다. 프레임·앱·설치 호스트 없이 실행하는 검증 후보이며, 제품 엔진을 교체하지 않는다.

저장소 루트에서 기존 로컬 Rust/MSVC 캐시, Node 22+, PowerShell 7/WIC, Pillow와 NumPy가 있는 Python을 사용한다. 아래 Python 경로는 이 저장소에서 검증한 기존 환경이다. 의존성을 새로 내려받거나 WASM을 다시 빌드하지 않는다.

```powershell
pwsh -NoProfile -File tools/native-runtime/Build.ps1
$work = 'work/native-runtime-20261107/worker-native'
$exe = Join-Path $work 'target/x86_64-pc-windows-msvc/release/examples/native_runtime.exe'
$py = './work/engine-research/camera-dng/python/Scripts/python.exe'
& $py -B tools/native-runtime/parity.py smoke $exe (Join-Path $work 'smoke-new')
```

`smoke`는 기존 로컬 BOY JPEG에서 320×224 crop을 만들고, 97×61 합성 RGB16 PNG도 생성한다. 두 입력으로 4가지 출력을 3회씩 호출하며, 잘못된 요청과 덮어쓰기 거부를 검사한다. 소형 입력과 결과는 신규 증거 폴더에 남는다. 각 명령에서 이미 있는 출력 폴더 대신 새 이름을 지정한다.

```powershell
& $py -B tools/native-runtime/parity.py compare $exe '<input>' tools/native-runtime/settings.json 192 3 (Join-Path $work 'compare-new')
& $exe '<input>' tools/native-runtime/settings.json rgba 192 3 (Join-Path $work 'preview-new.rgba')
```

- Rust 예제의 동작과 확장자: `rgba` → `.rgba`, `jpeg` → `.jpg`, `png16` → `.png`, `tiff16` → `.tif`. 마지막 반복 결과만 저장한다. 앞선 반복에서는 치수와 바이트 길이만 검사하므로 전체 반복의 픽셀 동일성은 보장하지 않는다. 원본은 읽기 전용이고 기존 출력에는 쓰지 않는다. Windows 예약 장치명 검사 등 제품 호스트의 저장 정책을 대신하지 않는다. 디스크 쓰기 실패 시 새로 만든 불완전한 파일이 남을 수 있다.
- 원본 파일 상한은 제품과 같은 20MiB다. 브리지가 지원하는 JPG/PNG/제한된 RGB16 TIFF만 디코딩한다. 긴 변은 1–8192, 반복은 1–100 정수이며, 실제 출력 치수는 브리지가 결정한다. 레시피는 UTF-8 보정 JSON으로 받아 브리지에서 검증한다. JPEG는 품질 95, 출력은 사진만 포함한다. 이 도구의 실행 결과가 제품 입력 지원 범위를 넓히지는 않는다.
- `report.json`은 인코딩된 파일 SHA, 형식과 치수, 내장 ICC, 양쪽 입력 메타데이터, 디코딩한 픽셀 차이, 반복 시간과 Windows 프로세스 메모리를 기록한다. JPEG는 동일 Pillow 디코더, PNG16/TIFF16은 WIC의 RGB48 샘플로 비교한다. 런타임별 형식 간 ICC 일관성과 native/WASM의 ICC 동일성은 별도로 기록한다. 픽셀 차이에는 임의 허용치를 두지 않는다.
- 각 런타임과 형식은 별도 프로세스에서 시작해 입력을 한 번 디코딩한다. 반복 RGBA는 동일 보정의 캐시를 재사용할 수 있고, 인코딩 API는 캐시를 비운다. 시간에는 파일 I/O를 제외한 각 API 호출과 결과 바이트 회수가 포함된다. Windows 작업 집합은 두 프로세스의 전체 값을 비교하며 Node의 런타임 비용도 포함한다. 샘플 간 피크를 놓칠 수 있고 WASM 선형 메모리 크기는 OS 메모리와 다른 지표다.
