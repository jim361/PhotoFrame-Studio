import { LatestTask } from './latestTask.ts';

export class WorkspaceSaveQueue<Input> {
  private queue: LatestTask<Input, void>;
  private flushing?: Promise<void>;
  constructor(save: (input: Input) => Promise<void>) { this.queue = new LatestTask(save); }
  save(input: Input) { return this.flushing ?? this.queue.request(input); }
  flush(input: Input) {
    // Delayed autosaves cannot replace the snapshot being flushed for window close.
    this.flushing ??= this.queue.request(input).finally(() => { this.flushing = undefined; });
    return this.flushing;
  }
}
