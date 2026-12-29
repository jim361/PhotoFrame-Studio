/* @ts-self-types="./lightcraft_bridge.d.ts" */

export class CompactJpeg {
    static __wrap(ptr) {
        const obj = Object.create(CompactJpeg.prototype);
        obj.__wbg_ptr = ptr;
        CompactJpegFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CompactJpegFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_compactjpeg_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    cache_bytes() {
        const ret = wasm.compactjpeg_cache_bytes(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.compactjpeg_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {Uint8Array} bytes
     * @param {string} json
     * @param {number} edge
     * @returns {CompactJpeg | undefined}
     */
    static open(bytes, json, edge) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.compactjpeg_open(ptr0, len0, ptr1, len1, edge);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] === 0 ? undefined : CompactJpeg.__wrap(ret[0]);
    }
    /**
     * @param {string} json
     * @param {number} edge
     * @returns {RenderedFrame | undefined}
     */
    render_fit(json, edge) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.compactjpeg_render_fit(this.__wbg_ptr, ptr0, len0, edge);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] === 0 ? undefined : RenderedFrame.__wrap(ret[0]);
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.compactjpeg_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) CompactJpeg.prototype[Symbol.dispose] = CompactJpeg.prototype.free;

export class EncodedPhoto {
    static __wrap(ptr) {
        const obj = Object.create(EncodedPhoto.prototype);
        obj.__wbg_ptr = ptr;
        EncodedPhotoFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EncodedPhotoFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_encodedphoto_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.encodedphoto_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint8Array}
     */
    take_bytes() {
        const ret = wasm.encodedphoto_take_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.encodedphoto_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) EncodedPhoto.prototype[Symbol.dispose] = EncodedPhoto.prototype.free;

export class ExternalLut {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ExternalLutFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_externallut_free(ptr, 0);
    }
    /**
     * @param {string} text
     */
    constructor(text) {
        const ptr0 = passStringToWasm0(text, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.externallut_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        ExternalLutFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
}
if (Symbol.dispose) ExternalLut.prototype[Symbol.dispose] = ExternalLut.prototype.free;

/**
 * An immutable decoded original plus an explicitly releasable render cache.
 */
export class LightCraftPhoto {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        LightCraftPhotoFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_lightcraftphoto_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get bit_depth() {
        const ret = wasm.lightcraftphoto_bit_depth(this.__wbg_ptr);
        return ret;
    }
    /**
     * Includes intermediate stage buffers, not the immutable original.
     * @returns {number}
     */
    cache_bytes() {
        const ret = wasm.lightcraftphoto_cache_bytes(this.__wbg_ptr);
        return ret >>> 0;
    }
    clear_cache() {
        wasm.lightcraftphoto_clear_cache(this.__wbg_ptr);
    }
    /**
     * @returns {string}
     */
    get color_origin() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.lightcraftphoto_color_origin(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get color_space() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.lightcraftphoto_color_space(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get exif_orientation() {
        const ret = wasm.lightcraftphoto_exif_orientation(this.__wbg_ptr);
        return ret;
    }
    /**
     * Explicit encoding options; legacy export APIs keep their sizing and bytes.
     * @param {string} json
     * @param {string} options_json
     * @returns {EncodedPhoto}
     */
    export_encoded(json, options_json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_encoded(this.__wbg_ptr, ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return EncodedPhoto.__wrap(ret[0]);
    }
    /**
     * @param {string} json
     * @param {string} options_json
     * @param {ExternalLut} lut
     * @param {number} strength
     * @returns {EncodedPhoto}
     */
    export_encoded_external(json, options_json, lut, strength) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        _assertClass(lut, ExternalLut);
        const ret = wasm.lightcraftphoto_export_encoded_external(this.__wbg_ptr, ptr0, len0, ptr1, len1, lut.__wbg_ptr, strength);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return EncodedPhoto.__wrap(ret[0]);
    }
    /**
     * Encode after applying an optional look to the quantized sRGB output.
     * @param {string} json
     * @param {string} options_json
     * @param {string} look_json
     * @returns {EncodedPhoto}
     */
    export_encoded_look(json, options_json, look_json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(options_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(look_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_encoded_look(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return EncodedPhoto.__wrap(ret[0]);
    }
    /**
     * Corrected photo only, sRGB JPEG quality 95 with 4:4:4 chroma.
     * @param {string} json
     * @returns {EncodedPhoto}
     */
    export_jpeg_original(json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_jpeg_original(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return EncodedPhoto.__wrap(ret[0]);
    }
    /**
     * Corrected image only: sRGB U16 samples and a newly generated matching ICC.
     * @param {string} json
     * @param {number} max_width
     * @param {number} max_height
     * @returns {Uint8Array}
     */
    export_png16(json, max_width, max_height) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_png16(this.__wbg_ptr, ptr0, len0, max_width, max_height);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Explicit full-resolution export; the older 2048px export contract is unchanged.
     * @param {string} json
     * @returns {Uint8Array}
     */
    export_png16_original(json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_png16_original(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Tight RGB16 sRGB samples for callers that already handle encoding or compositing.
     * @param {string} json
     * @param {number} max_edge
     * @param {string} look_json
     * @returns {RenderedRgb16}
     */
    export_rgb16(json, max_edge, look_json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(look_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_rgb16(this.__wbg_ptr, ptr0, len0, max_edge, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RenderedRgb16.__wrap(ret[0]);
    }
    /**
     * @param {string} json
     * @param {number} max_edge
     * @param {ExternalLut} lut
     * @param {number} strength
     * @returns {RenderedRgb16}
     */
    export_rgb16_external(json, max_edge, lut, strength) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        _assertClass(lut, ExternalLut);
        const ret = wasm.lightcraftphoto_export_rgb16_external(this.__wbg_ptr, ptr0, len0, max_edge, lut.__wbg_ptr, strength);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RenderedRgb16.__wrap(ret[0]);
    }
    /**
     * Corrected photo only, lossless RGB16 TIFF with a matching sRGB ICC.
     * @param {string} json
     * @returns {EncodedPhoto}
     */
    export_tiff16_original(json) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_export_tiff16_original(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return EncodedPhoto.__wrap(ret[0]);
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.lightcraftphoto_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Decode the full source so even a single nonopaque alpha sample is rejected.
     * @param {Uint8Array} bytes
     */
    constructor(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        LightCraftPhotoFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Render original engine defaults with exposure as the only editable value.
     * @param {number} exposure
     * @param {number} max_width
     * @param {number} max_height
     * @returns {RenderedFrame}
     */
    render(exposure, max_width, max_height) {
        const ret = wasm.lightcraftphoto_render(this.__wbg_ptr, exposure, max_width, max_height);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RenderedFrame.__wrap(ret[0]);
    }
    /**
     * Strict, independent settings contract. New APIs never upscale the source.
     * @param {string} json
     * @param {number} max_width
     * @param {number} max_height
     * @returns {RenderedFrame}
     */
    render_settings(json, max_width, max_height) {
        const ptr0 = passStringToWasm0(json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.lightcraftphoto_render_settings(this.__wbg_ptr, ptr0, len0, max_width, max_height);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RenderedFrame.__wrap(ret[0]);
    }
    /**
     * @returns {number}
     */
    get source_height() {
        const ret = wasm.lightcraftphoto_source_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get source_width() {
        const ret = wasm.lightcraftphoto_source_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.lightcraftphoto_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) LightCraftPhoto.prototype[Symbol.dispose] = LightCraftPhoto.prototype.free;

export class RenderedFrame {
    static __wrap(ptr) {
        const obj = Object.create(RenderedFrame.prototype);
        obj.__wbg_ptr = ptr;
        RenderedFrameFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RenderedFrameFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_renderedframe_free(ptr, 0);
    }
    /**
     * @param {ExternalLut} lut
     * @param {number} strength
     */
    apply_external_look(lut, strength) {
        _assertClass(lut, ExternalLut);
        const ret = wasm.renderedframe_apply_external_look(this.__wbg_ptr, lut.__wbg_ptr, strength);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {string} look_json
     */
    apply_look(look_json) {
        const ptr0 = passStringToWasm0(look_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.renderedframe_apply_look(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.renderedframe_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Match the editor histogram's zero-based pixel stride and preserve alpha bytes.
     * @param {number} max_pixels
     * @returns {Uint8Array}
     */
    sample_rgba(max_pixels) {
        const ret = wasm.renderedframe_sample_rgba(this.__wbg_ptr, max_pixels);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Transfers the byte vector once. A second call returns an empty array.
     * @returns {Uint8Array}
     */
    take_rgba() {
        const ret = wasm.renderedframe_take_rgba(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.renderedframe_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) RenderedFrame.prototype[Symbol.dispose] = RenderedFrame.prototype.free;

export class RenderedRgb16 {
    static __wrap(ptr) {
        const obj = Object.create(RenderedRgb16.prototype);
        obj.__wbg_ptr = ptr;
        RenderedRgb16Finalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RenderedRgb16Finalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_renderedrgb16_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.renderedrgb16_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {Uint16Array}
     */
    take_samples() {
        const ret = wasm.renderedrgb16_take_samples(this.__wbg_ptr);
        var v1 = getArrayU16FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 2, 2);
        return v1;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.renderedrgb16_width(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) RenderedRgb16.prototype[Symbol.dispose] = RenderedRgb16.prototype.free;

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @param {number} sensitivity
 * @param {boolean} bright
 * @param {boolean} film
 * @returns {string}
 */
export function detect_dust(width, height, rgba, sensitivity, bright, film) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.detect_dust(width, height, ptr0, len0, sensitivity, bright, film);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @param {number} sensitivity
 * @param {boolean} bright
 * @returns {string}
 */
export function detect_scratches(width, height, rgba, sensitivity, bright) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.detect_scratches(width, height, ptr0, len0, sensitivity, bright);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The editor supplies an upright, unframed sRGB preview. Positive corrections turn clockwise.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {number | undefined}
 */
export function level_preview(width, height, rgba) {
    const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.level_preview(width, height, ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    return ret[0] === 0 ? undefined : ret[1];
}

/**
 * Inspect the preview without changing the source pixels or the render recipe.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @param {number} threshold
 * @returns {Uint8Array}
 */
export function visualize_spots(width, height, rgba, threshold) {
    const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.visualize_spots(width, height, ptr0, len0, threshold);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./lightcraft_bridge_bg.js": import0,
    };
}

const CompactJpegFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_compactjpeg_free(ptr, 1));
const EncodedPhotoFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_encodedphoto_free(ptr, 1));
const ExternalLutFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_externallut_free(ptr, 1));
const LightCraftPhotoFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_lightcraftphoto_free(ptr, 1));
const RenderedFrameFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_renderedframe_free(ptr, 1));
const RenderedRgb16Finalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_renderedrgb16_free(ptr, 1));

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayU16FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint16ArrayMemory0().subarray(ptr / 2, ptr / 2 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint16ArrayMemory0 = null;
function getUint16ArrayMemory0() {
    if (cachedUint16ArrayMemory0 === null || cachedUint16ArrayMemory0.byteLength === 0) {
        cachedUint16ArrayMemory0 = new Uint16Array(wasm.memory.buffer);
    }
    return cachedUint16ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedUint16ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('lightcraft_bridge_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
