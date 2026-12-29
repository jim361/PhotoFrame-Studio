// WebView2 can retain several photo-sized backing stores between GC cycles.
// Detach only private scratch buffers, never shared, cached or still visible pixels.
export function releaseScratch(buffer: ArrayBuffer) {
  if (buffer.byteLength >= 1024 * 1024 && 'transfer' in buffer && typeof buffer.transfer === 'function') {
    try { buffer.transfer(0); } catch { /* Non-transferable IPC storage is reclaimed by GC. */ }
  }
}
