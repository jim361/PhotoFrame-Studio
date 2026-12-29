import assert from 'node:assert/strict';
// CPU raster only. Font metrics and logo decoding are command fixtures, never visual QA.
export class Canvas {
  _width = 1; _height = 1; data = new Uint8ClampedArray(4); ctx;
  constructor() { this.ctx = new Context(this); }
  get width() { return this._width; }
  get height() { return this._height; }
  set width(value) { this._width = value; this.data = new Uint8ClampedArray(this.width * this.height * 4); }
  set height(value) { this._height = value; this.data = new Uint8ClampedArray(this.width * this.height * 4); }
  getContext() { return this.ctx; }

}
class Context {
  fillStyle = '#000000'; globalCompositeOperation = 'source-over'; globalAlpha = 1;
  tx = 0; ty = 0; stack = []; crop; ops = []; font = '10px sans-serif';
  constructor(canvas) { this.canvas = canvas; }
  getContextAttributes() { return { colorSpace: 'srgb', colorType: 'unorm8' }; }
  save() { this.stack.push({ tx: this.tx, ty: this.ty, crop: this.crop, fillStyle: this.fillStyle, globalCompositeOperation: this.globalCompositeOperation }); }
  restore() { Object.assign(this, this.stack.pop()); }
  translate(x, y) { this.tx += x; this.ty += y; }
  scale(x, y) { assert.equal(x, 1); assert.equal(y, 1); }
  rotate(angle) { assert.ok(angle === 0 || angle === Math.PI / 2); this.ops.push({ kind: 'rotate', angle }); }
  resetTransform() { this.tx = this.ty = 0; }
  beginPath() {}
  clearRect(x, y, width, height) {
    const crop = this.crop; this.crop = undefined;
    this.paint(x, y, width, height, () => [0,0,0,0]); this.crop = crop;
  }
  moveTo(...args) { this.ops.push({kind:'moveTo',args}); }
  lineTo(...args) { this.ops.push({kind:'lineTo',args}); }
  stroke() { this.ops.push({kind:'stroke'}); }
  rect(x, y, width, height) { this.crop = { x, y, width, height }; }
  clip() {}
  fillRect(x, y, width, height) {
    if (this.globalCompositeOperation === 'destination-over') return; // fixtures are opaque
    const rgb = this.fillStyle.startsWith('rgb') ? this.fillStyle.match(/\d+/g).slice(0, 3).map(Number)
      : this.fillStyle.match(/[0-9a-f]{2}/gi).map(value => parseInt(value, 16));
    this.paint(x, y, width, height, () => [...rgb, 255]);
  }
  paint(x, y, width, height, sample) {
    x += this.tx; y += this.ty;
    for (let py = Math.max(0, Math.ceil(y)); py < Math.min(this.canvas.height, y + height); py++) {
      for (let px = Math.max(0, Math.ceil(x)); px < Math.min(this.canvas.width, x + width); px++) {
        if (this.crop && (px < this.crop.x || py < this.crop.y || px >= this.crop.x + this.crop.width || py >= this.crop.y + this.crop.height)) continue;
        this.canvas.data.set(sample(px - x, py - y), 4 * (py * this.canvas.width + px));
      }
    }
  }
  drawImage(source, ...args) {
    this.ops.push({ kind: 'drawImage', args, logo: !!source.logo });
    if (source.logo) return;
    let sx = 0, sy = 0, sw = source.width, sh = source.height, dx, dy, dw, dh;
    if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    else { [dx, dy, dw = sw, dh = sh] = args; }
    this.paint(dx, dy, dw, dh, (x, y) => {
      // A 1:1 band copy must sample exactly the matching source pixel.
      const px = Math.min(source.width - 1, Math.max(0, Math.floor(sx + x * (sw / dw))));
      const py = Math.min(source.height - 1, Math.max(0, Math.floor(sy + y * (sh / dh))));
      return source.data.subarray(4 * (py * source.width + px), 4 * (py * source.width + px) + 4);
    });
  }
  getImageData(x, y, width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) data.set(this.canvas.data.subarray(4 * ((y + row) * this.canvas.width + x), 4 * ((y + row) * this.canvas.width + x + width)), row * width * 4);
    return { width, height, data };
  }
  createImageData(width, height) { return { width, height, data: new Uint8ClampedArray(width * height * 4) }; }
  putImageData(image, x, y) {
    for (let row = 0; row < image.height; row++) this.canvas.data.set(image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4), ((row + y) * this.canvas.width + x) * 4);
  }
  measureText(text) { return { width: Array.from(text).length * Number(/([\d.]+)px/.exec(this.font)[1]) * .52 }; }
  fillText(...args) { this.ops.push({ kind: 'fillText', args, font: this.font }); }
}

// Rasterize one synthetic ink pixel at the shaped run's position.
export function rasterizeSolverText(canvas, rgba) {
  canvas.ctx.scale = () => {};
  canvas.ctx.fillText = (_text, x, y) => canvas.ctx.paint(x, y - 1, 1, 1, () => rgba);
  return canvas;
}

export function installCanvas() {
  globalThis.OffscreenCanvas = class extends Canvas {
    constructor(width, height) { super(); this.width = width; this.height = height; }
  };
  globalThis.document = { fonts: { ready: Promise.resolve(), load: async () => [] },
    createElement: tag => { assert.equal(tag, 'canvas'); return new Canvas(); } };
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  globalThis.Image = class {
    logo = true; naturalWidth = 180; naturalHeight = 50;
    set src(_value) { queueMicrotask(() => this.onload?.()); }
    async decode() {}
  };
}
