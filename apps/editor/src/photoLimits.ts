// Windows working originals and their rendered photos share a pixel budget.
// A finished print can be larger than its photo because the frame is additive.
export const maxSourceBytes = 128 * 1024 * 1024;
export const maxPhotoPixels = 64_000_000;
export const maxPhotoEdge = 12_288;
export const maxFramePixels = 128_000_000;
export const maxFrameEdge = 16_384;
export const maxNativeOutputBytes = 384 * 1024 * 1024;
export const maxFrame8Bytes = 512 * 1024 * 1024;
export const maxFrame16Bytes = 768 * 1024 * 1024;
