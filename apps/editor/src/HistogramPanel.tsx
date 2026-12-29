import type { Histogram } from './histogram';
export default function HistogramPanel({ value, clipping, toggle }: { value: Histogram | null; clipping: boolean; toggle: () => void }) {
  const scale = value ? Math.max(1, ...value.red, ...value.green, ...value.blue) : 1;
  return <details className="histogram-panel"><summary>히스토그램<span>{value ? `암부 ${(value.shadows / value.pixels * 100 || 0).toFixed(1)}% · 명부 ${(value.highlights / value.pixels * 100 || 0).toFixed(1)}%` : '사진 분석 중'}</span></summary>
    <div className="histogram-body"><svg viewBox="0 0 256 60" preserveAspectRatio="none" role="img" aria-label="사진 영역 RGB 히스토그램">
      {value && (['red', 'green', 'blue'] as const).map((channel, index) => <polyline key={channel} points={value[channel].map((v, i) => `${i},${60 - Math.sqrt(v / scale) * 58}`).join(' ')} fill="none" stroke={['#f47c7c', '#8ac79b', '#7baaf0'][index]} strokeWidth="1" />)}
    </svg><button type="button" aria-pressed={clipping} onClick={toggle}>클리핑 표시 {clipping ? '켜짐' : '꺼짐'}</button></div>
  </details>;
}
