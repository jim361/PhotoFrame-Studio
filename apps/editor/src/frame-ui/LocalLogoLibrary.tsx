import { invoke, isTauri } from '@tauri-apps/api/core';
import { useState } from 'react';
import { brandCatalog, logoId, replaceBrands, type Brand } from './brandCatalog';

type Folder = { files: { name: string; bytes: number[] }[]; skipped: number };
let note = '';
let refresh: Promise<void> | undefined;
let redraw = () => {};

async function readFolder() {
  try {
    const result = await invoke<Folder>('desktop_read_logos');
    const next: Brand[] = [];
    let skipped = result.skipped;
    for (const { name, bytes } of result.files) {
      const id = logoId(name);
      if (!id || next.some(brand => brand.id === id)) { skipped++; continue; }
      try {
        const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
        const reader = new FileReader();
        const url = await new Promise<string>((resolve, reject) => {
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        const image = new Image();
        image.src = url;
        await image.decode();
        const { naturalWidth: width, naturalHeight: height } = image;
        if (!width || !height || width > 2048 || height > 2048) { skipped++; continue; }
        next.push({ id, label: name.trim(), url, width, height, monochrome: false, neutralMonochrome: false });
      } catch { skipped++; }
    }
    replaceBrands(next);
    note = skipped ? '일부 파일을 건너뛰었습니다. 이름 중복, PNG 형식과 크기를 확인하세요.' : '';
  } catch {
    note = '로고 폴더를 읽지 못했습니다. 기존 목록을 유지합니다.';
  }
}

export async function initLogos(onChange: () => void) {
  if (isTauri()) await readFolder();
  redraw = onChange;
}

export function LocalLogoLibrary() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(note);
  if (!isTauri()) return null;
  async function reload() {
    setBusy(true);
    refresh ??= readFolder().then(redraw).finally(() => { refresh = undefined; });
    try {
      await refresh;
      setMessage(note || ('등록된 로고 ' + brandCatalog.length + '개'));
    } finally { setBusy(false); }
  }
  async function open() {
    try {
      await invoke('desktop_open_logo_folder');
      setMessage('사용 권한이 있는 이미지를 제조사명.png로 넣고 새로고침하세요.');
    } catch { setMessage('로고 폴더를 열 수 없습니다.'); }
  }
  return <div className="local-logos">
    <div>
      <button type="button" className="frame-action" onClick={open}>로고 폴더 열기</button>
      <button type="button" className="frame-action" disabled={busy} onClick={reload}
        aria-label="로고 새로고침">{busy ? '읽는 중…' : '새로고침'}</button>
    </div>
    <p className="control-note" role="status">{message || (!brandCatalog.length && '제조사명.png · 최대 2048 × 2048, 1 MiB')}</p>
  </div>;
}
