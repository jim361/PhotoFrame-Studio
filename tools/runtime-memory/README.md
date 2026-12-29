# 프로세스 identity 감사 도구

Windows x64 CPython 3.12 이상에서 새로 실행한 headless 검사 트리의 생성·종료를 관찰한다. 기존 앱에 attach하지 않으며 제품 기본 처리·IPC·WASM을 변경하지 않는다.

저장소 루트에서 `python -I -B tools/runtime-memory/debug_observer.py helper <새-run-ID>`로 실행한다. CLI는 `helper`, `host`, `crash`, `timeout`만 허용한다. `--timeout` 기본값은 15초, 최대는 30초이며 `host`의 최소값은 15초다. 기존 JSON config, 명령과 출력 경로 인수, `PHOTOFRAME_RUN_*` 환경은 실행 허가로 사용하지 않는다.

CLI가 공용 `Run`으로 `work/features-20261108/runtime-memory/features-01/runs/<새-run-ID>`를 배타 생성한다. `config.json`은 생성되는 증거이며 입력이 아니다. `artifacts/observer`와 (helper/host만) `artifacts/fixture`는 서로 다른 새 폴더다. `helper_fixture.py`와 `host_fixture.py`는 내부 모듈이다.

`helper`는 8×8 JPEG와 decode 거부 2건, `host`는 MockRuntime IPC/저장/사전 취소를 검사한다. **둘 다 이전 round-03 동결 fixture이며, 현재 공용 helper 교체나 새 코어·새 host를 검증하지 않는다.** 직접 helper는 이전 `accepted-freeze.json`의 `resourceRoot/native`만 사용하며, 동결 기록·보관 native manifest·EXE의 SHA와 manifest의 helper identity를 검사한다. 공용 `apps/editor/src-tauri/resources/native`를 읽지 않는다.

링크로 연결된 fixture 입력을 읽지 않는다. 두 모듈은 실행 파일의 고정 SHA를 실행 전후 확인하며, `-O`에도 해시 검사는 유지된다. host는 8초의 전체 IPC 마감과 제한된 종료 대기를 두고, 오류에서는 자기 `Popen` 핸들로만 종료를 시도한다. host가 소유한 native helper Job의 강제 회수는 host 종료 시 Windows의 마지막 Job 핸들 닫힘에 의존한다. 이 도구는 host 실패에서 하위 Job 회수를 별도로 확인했다고 보고하지 않는다.

`debug_observer.observe(command, cwd, output, timeout)`는 전용 관찰기 프로세스에서 사용한다. 준비된 새 evidence 폴더의 `processes.json`, `events.jsonl`, `stdout.log`, `stderr.log`를 배타 생성한다. 이 함수 자체는 LOAD 검사나 OS sandbox가 아니다. 큰 실행은 현재 `features-01` LOAD의 정확한 허가·입력 동결 아래 `Run.heavy`로 시작해야 한다. 치명적인 Win32 API 실패 후에는 전용 관찰기 프로세스를 종료한다.

`status=ok`는 관찰이 완료됐다는 뜻이다. fixture 성공은 `rootExitCode`와 요청·출력 검증으로 별도 판단한다. CLI는 helper/host가 실패하면 0을 반환하지 않는다.

`DEBUG_PROCESS` 이벤트는 continue 전에 대상을 정지시킨다. `eventHandlingNs`는 수신 이후 처리 시간만 기록하며 OS 전달·스케줄링의 전체 부하는 포함하지 않는다. identity 감사 실행을 수동 성능·메모리 표본과 직접 비교하지 않는다.

생성 시 핸들을 복제하여 PID 재사용과 종료 후 `OpenProcess` 경합을 피한다. 종료 이벤트 continue 후 복제 핸들의 signaled/exit time/exit code를 확인하고 닫는다. 부모 PID와 확인 가능한 부모 생성 시각을 기록한다. 실패한 항목은 회수 성공으로 추정하지 않는다. stdout/stderr는 직접 파일로 보내므로 pipe EOF 확인이 필요한 하네스는 기존 pipe 관찰을 유지한다.
