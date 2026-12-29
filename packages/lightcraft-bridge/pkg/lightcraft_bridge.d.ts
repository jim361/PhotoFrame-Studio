/* tslint:disable */
/* eslint-disable */

export class CompactJpeg {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    cache_bytes(): number;
    static open(bytes: Uint8Array, json: string, edge: number): CompactJpeg | undefined;
    render_fit(json: string, edge: number): RenderedFrame | undefined;
    readonly height: number;
    readonly width: number;
}

export class EncodedPhoto {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    take_bytes(): Uint8Array;
    readonly height: number;
    readonly width: number;
}

export class ExternalLut {
    free(): void;
    [Symbol.dispose](): void;
    constructor(text: string);
}

/**
 * An immutable decoded original plus an explicitly releasable render cache.
 */
export class LightCraftPhoto {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Includes intermediate stage buffers, not the immutable original.
     */
    cache_bytes(): number;
    clear_cache(): void;
    /**
     * Explicit encoding options; legacy export APIs keep their sizing and bytes.
     */
    export_encoded(json: string, options_json: string): EncodedPhoto;
    export_encoded_external(json: string, options_json: string, lut: ExternalLut, strength: number): EncodedPhoto;
    /**
     * Encode after applying an optional look to the quantized sRGB output.
     */
    export_encoded_look(json: string, options_json: string, look_json: string): EncodedPhoto;
    /**
     * Corrected photo only, sRGB JPEG quality 95 with 4:4:4 chroma.
     */
    export_jpeg_original(json: string): EncodedPhoto;
    /**
     * Corrected image only: sRGB U16 samples and a newly generated matching ICC.
     */
    export_png16(json: string, max_width: number, max_height: number): Uint8Array;
    /**
     * Explicit full-resolution export; the older 2048px export contract is unchanged.
     */
    export_png16_original(json: string): Uint8Array;
    /**
     * Tight RGB16 sRGB samples for callers that already handle encoding or compositing.
     */
    export_rgb16(json: string, max_edge: number, look_json: string): RenderedRgb16;
    export_rgb16_external(json: string, max_edge: number, lut: ExternalLut, strength: number): RenderedRgb16;
    /**
     * Corrected photo only, lossless RGB16 TIFF with a matching sRGB ICC.
     */
    export_tiff16_original(json: string): EncodedPhoto;
    /**
     * Decode the full source so even a single nonopaque alpha sample is rejected.
     */
    constructor(bytes: Uint8Array);
    /**
     * Render original engine defaults with exposure as the only editable value.
     */
    render(exposure: number, max_width: number, max_height: number): RenderedFrame;
    /**
     * Strict, independent settings contract. New APIs never upscale the source.
     */
    render_settings(json: string, max_width: number, max_height: number): RenderedFrame;
    readonly bit_depth: number;
    readonly color_origin: string;
    readonly color_space: string;
    readonly exif_orientation: number;
    readonly height: number;
    readonly source_height: number;
    readonly source_width: number;
    readonly width: number;
}

export class RenderedFrame {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    apply_external_look(lut: ExternalLut, strength: number): void;
    apply_look(look_json: string): void;
    /**
     * Match the editor histogram's zero-based pixel stride and preserve alpha bytes.
     */
    sample_rgba(max_pixels: number): Uint8Array;
    /**
     * Transfers the byte vector once. A second call returns an empty array.
     */
    take_rgba(): Uint8Array;
    readonly height: number;
    readonly width: number;
}

export class RenderedRgb16 {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    take_samples(): Uint16Array;
    readonly height: number;
    readonly width: number;
}

export function detect_dust(width: number, height: number, rgba: Uint8Array, sensitivity: number, bright: boolean, film: boolean): string;

export function detect_scratches(width: number, height: number, rgba: Uint8Array, sensitivity: number, bright: boolean): string;

/**
 * The editor supplies an upright, unframed sRGB preview. Positive corrections turn clockwise.
 */
export function level_preview(width: number, height: number, rgba: Uint8Array): number | undefined;

/**
 * Inspect the preview without changing the source pixels or the render recipe.
 */
export function visualize_spots(width: number, height: number, rgba: Uint8Array, threshold: number): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_compactjpeg_free: (a: number, b: number) => void;
    readonly __wbg_encodedphoto_free: (a: number, b: number) => void;
    readonly __wbg_externallut_free: (a: number, b: number) => void;
    readonly __wbg_lightcraftphoto_free: (a: number, b: number) => void;
    readonly __wbg_renderedframe_free: (a: number, b: number) => void;
    readonly __wbg_renderedrgb16_free: (a: number, b: number) => void;
    readonly compactjpeg_cache_bytes: (a: number) => number;
    readonly compactjpeg_height: (a: number) => number;
    readonly compactjpeg_open: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly compactjpeg_render_fit: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly compactjpeg_width: (a: number) => number;
    readonly detect_dust: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly detect_scratches: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly encodedphoto_height: (a: number) => number;
    readonly encodedphoto_take_bytes: (a: number) => [number, number];
    readonly encodedphoto_width: (a: number) => number;
    readonly externallut_new: (a: number, b: number) => [number, number, number];
    readonly level_preview: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly lightcraftphoto_bit_depth: (a: number) => number;
    readonly lightcraftphoto_cache_bytes: (a: number) => number;
    readonly lightcraftphoto_clear_cache: (a: number) => void;
    readonly lightcraftphoto_color_origin: (a: number) => [number, number];
    readonly lightcraftphoto_color_space: (a: number) => [number, number];
    readonly lightcraftphoto_exif_orientation: (a: number) => number;
    readonly lightcraftphoto_export_encoded: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly lightcraftphoto_export_encoded_external: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly lightcraftphoto_export_encoded_look: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly lightcraftphoto_export_jpeg_original: (a: number, b: number, c: number) => [number, number, number];
    readonly lightcraftphoto_export_png16: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly lightcraftphoto_export_png16_original: (a: number, b: number, c: number) => [number, number, number, number];
    readonly lightcraftphoto_export_rgb16: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly lightcraftphoto_export_rgb16_external: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly lightcraftphoto_export_tiff16_original: (a: number, b: number, c: number) => [number, number, number];
    readonly lightcraftphoto_height: (a: number) => number;
    readonly lightcraftphoto_new: (a: number, b: number) => [number, number, number];
    readonly lightcraftphoto_render: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly lightcraftphoto_render_settings: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly lightcraftphoto_source_height: (a: number) => number;
    readonly lightcraftphoto_source_width: (a: number) => number;
    readonly lightcraftphoto_width: (a: number) => number;
    readonly renderedframe_apply_external_look: (a: number, b: number, c: number) => [number, number];
    readonly renderedframe_apply_look: (a: number, b: number, c: number) => [number, number];
    readonly renderedframe_height: (a: number) => number;
    readonly renderedframe_sample_rgba: (a: number, b: number) => [number, number];
    readonly renderedframe_take_rgba: (a: number) => [number, number];
    readonly renderedframe_width: (a: number) => number;
    readonly renderedrgb16_height: (a: number) => number;
    readonly renderedrgb16_take_samples: (a: number) => [number, number];
    readonly renderedrgb16_width: (a: number) => number;
    readonly visualize_spots: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
