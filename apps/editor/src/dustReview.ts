import { canAddStroke, isDuplicateMark } from './dustSelection.ts';
import { dustLimit, scratchLimit, type DustMark } from './nativeSettings.ts';

export type Candidate = { mark: DustMark; bright: boolean; held: boolean };

function alternate(dark: Candidate[], light: Candidate[]): Candidate[] {
  const result: Candidate[] = [];
  for (let i = 0; i < Math.max(dark.length, light.length); i++) {
    if (dark[i]) result.push(dark[i]);
    if (light[i]) result.push(light[i]);
  }
  return result;
}

export function reviewCandidates(
  current: DustMark[], dark: DustMark[], light: DustMark[],
  width: number, height: number, sourceLong: number,
): Candidate[] {
  const seen = current.slice();
  const holdRadius = 20 / sourceLong;
  function collect(marks: DustMark[], bright: boolean) {
    const ready: Candidate[] = [], deferred: Candidate[] = [];
    for (const mark of marks) {
      if (isDuplicateMark(seen, mark, width, height)) continue;
      seen.push(mark);
      const held = !mark.path && mark.radius >= holdRadius;
      (held ? deferred : ready).push({ mark, bright, held });
    }
    return { ready, deferred };
  }

  const darkGroup = collect(dark, false);
  const lightGroup = collect(light, true);
  return [
    ...alternate(darkGroup.ready, lightGroup.ready),
    ...alternate(darkGroup.deferred, lightGroup.deferred),
  ];
}

export function approvalBlock(current: DustMark[], mark: DustMark, width: number, height: number): string {
  if (isDuplicateMark(current, mark, width, height)) return '이미 선택한 곳과 중복됩니다.';
  if (current.length >= dustLimit) return `먼지와 흠집은 합쳐서 최대 ${dustLimit}곳까지 선택할 수 있습니다.`;
  if (mark.path && !canAddStroke(current, mark)) {
    if (current.filter(m => m.path).length >= scratchLimit) return `흠집은 최대 ${scratchLimit}개까지 선택할 수 있습니다.`;
    return '선이 너무 짧거나 흠집의 총길이 한도를 넘습니다.';
  }
  return '';
}
