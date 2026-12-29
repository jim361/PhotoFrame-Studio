export class Superseded extends Error { constructor() { super('새 편집 요청으로 대체됐습니다.'); } }

type Job<Input, Output> = { input: Input; resolve: (value: Output) => void; reject: (reason: unknown) => void; version: number };

// One running job plus one replaceable pending job prevents a slider from building a render backlog.
export class LatestTask<Input, Output> {
  private active = false;
  private pending?: Job<Input, Output>;
  private version = 0;
  private disposed = false;
  private execute: (input: Input) => Promise<Output>;
  private discard?: (result: Output) => void;
  constructor(execute: (input: Input) => Promise<Output>, discard?: (result: Output) => void) { this.execute = execute; this.discard = discard; }
  request(input: Input): Promise<Output> {
    if (this.disposed) return Promise.reject(new Superseded());
    const version = ++this.version;
    this.pending?.reject(new Superseded());
    return new Promise((resolve, reject) => {
      this.pending = { input, resolve, reject, version };
      if (!this.active) void this.run();
    });
  }
  dispose() { this.disposed = true; ++this.version; this.pending?.reject(new Superseded()); this.pending = undefined; }
  private async run() {
    const job = this.pending;
    if (!job || this.disposed) return;
    this.pending = undefined;
    this.active = true;
    try {
      const result = await this.execute(job.input);
      if (job.version === this.version && !this.disposed) job.resolve(result);
      else { this.discard?.(result); job.reject(new Superseded()); }
    } catch (error) { job.reject(error); }
    finally { this.active = false; if (this.pending) void this.run(); }
  }
}
