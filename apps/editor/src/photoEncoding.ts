export type PhotoEncodingOptions = {
  format: 'jpeg' | 'png16' | 'tiff16';
  maxEdge?: number;
  quality?: number;
};

/** Validate before JSON serialization so NaN, undefined and unknown keys cannot disappear. */
export function validatePhotoEncoding(options: unknown, edgeLimit = 8192): PhotoEncodingOptions {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) {
    throw new Error('출력 옵션은 객체여야 합니다.');
  }
  const value = options as Record<string, unknown>;
  if (Reflect.ownKeys(value).some(key => key !== 'format' && key !== 'maxEdge' && key !== 'quality')) {
    throw new Error('알 수 없는 출력 옵션입니다.');
  }
  if (!Object.hasOwn(value, 'format') || (value.format !== 'jpeg' && value.format !== 'png16' && value.format !== 'tiff16')) {
    throw new Error('지원하지 않는 출력 형식입니다.');
  }
  const result: PhotoEncodingOptions = { format: value.format };
  if (Object.hasOwn(value, 'maxEdge')) {
    if (typeof value.maxEdge !== 'number' || !Number.isInteger(value.maxEdge) || value.maxEdge < 1 || value.maxEdge > edgeLimit) {
      throw new Error(`출력 긴 변은 1~${edgeLimit}px의 정수여야 합니다.`);
    }
    result.maxEdge = value.maxEdge;
  }
  if (Object.hasOwn(value, 'quality')) {
    if (value.format !== 'jpeg' || typeof value.quality !== 'number' || !Number.isInteger(value.quality) || value.quality < 1 || value.quality > 100) {
      throw new Error('품질은 JPEG에서만 1~100의 정수로 지정할 수 있습니다.');
    }
    result.quality = value.quality;
  }
  return result;
}
