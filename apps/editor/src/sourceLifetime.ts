/** Replaced photo URLs remain valid until in-flight exports finish decoding them. */
export class SourceLifetime {
  private readers = new Map<string, number>();
  private retired = new Set<string>();
  private revoke: (url: string) => void;
  constructor(revoke: (url: string) => void) { this.revoke = revoke; }
  pin(url: string) { this.readers.set(url, (this.readers.get(url) ?? 0) + 1); }
  unpin(url: string) {
    const remaining = (this.readers.get(url) ?? 1) - 1;
    if (remaining > 0) this.readers.set(url, remaining);
    else { this.readers.delete(url); if (this.retired.delete(url)) this.revoke(url); }
  }
  retire(url: string | undefined) {
    if (!url?.startsWith('blob:')) return;
    if (this.readers.has(url)) this.retired.add(url);
    else this.revoke(url);
  }
}
