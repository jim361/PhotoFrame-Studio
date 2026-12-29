import { Superseded } from './latestTask.ts';

export class PhotoSourceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : '사진 원본을 읽을 수 없습니다.', { cause });
    this.name = 'PhotoSourceError';
  }
}

export function sourceError(reason: unknown): never {
  if (reason instanceof Superseded || reason instanceof PhotoSourceError) throw reason;
  throw new PhotoSourceError(reason);
}
