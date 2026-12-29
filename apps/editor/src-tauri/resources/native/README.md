# Native helper 빌드 리소스

`tools/desktop/Build.ps1`이 별도 helper를 빌드하거나 명시적으로 지정한 검증 산출물을 준비한다. 이 폴더의 `native_helper.exe`, `native-manifest.json`, `NOTICE.txt`는 생성 파일이다. helper와 manifest를 같은 실행의 쌍으로 사용하며 호스트에는 manifest를 컴파일해 넣는다. native 처리기를 처음 준비할 때 EXE의 크기와 SHA-256을 확인하고 읽기 공유 핸들을 유지한다.

수학 호환 심볼은 helper EXE에만 링크한다. 0.1.68의 Windows 작업실에서는 작업을 다시 열 때도 [native helper](../../../src/nativeRuntime.ts)를 사용한다.
