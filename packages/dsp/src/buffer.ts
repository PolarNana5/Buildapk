import type { AudioBlock } from './types.js';

/** A pool of reusable stereo buffers so the audio thread never allocates. */
export class BlockPool {
  private free: AudioBlock[] = [];
  private readonly capacity: number;

  constructor(capacity = 32, private readonly blockSize = 128) {
    this.capacity = capacity;
    for (let i = 0; i < capacity; i++) {
      this.free.push(this.createBlock());
    }
  }

  private createBlock(): AudioBlock {
    return {
      left: new Float32Array(this.blockSize),
      right: new Float32Array(this.blockSize),
      frames: this.blockSize,
    };
  }

  acquire(): AudioBlock {
    return this.free.pop() ?? this.createBlock();
  }

  release(block: AudioBlock): void {
    if (this.free.length < this.capacity) {
      block.left.fill(0);
      block.right.fill(0);
      this.free.push(block);
    }
  }
}

/** Silence both channels of a block. */
export function clearBlock(block: AudioBlock): void {
  block.left.fill(0, 0, block.frames);
  block.right.fill(0, 0, block.frames);
}

/** Copy `src` into `dst` over `frames` samples. */
export function copyBlock(src: AudioBlock, dst: AudioBlock, frames = src.frames): void {
  dst.left.set(src.left.subarray(0, frames));
  dst.right.set(src.right.subarray(0, frames));
  dst.frames = frames;
}

/** dst += src * gain */
export function addBlock(dst: AudioBlock, src: AudioBlock, gain = 1): void {
  const n = Math.min(dst.frames, src.frames);
  for (let i = 0; i < n; i++) {
    dst.left[i] += src.left[i] * gain;
    dst.right[i] += src.right[i] * gain;
  }
}

/** dst = mix(dst, src, amount) with equal-power crossfade semantics. */
export function mixBlock(dst: AudioBlock, src: AudioBlock, amount: number): void {
  const n = Math.min(dst.frames, src.frames);
  const a = Math.max(0, Math.min(1, amount));
  const inv = 1 - a;
  for (let i = 0; i < n; i++) {
    dst.left[i] = dst.left[i] * inv + src.left[i] * a;
    dst.right[i] = dst.right[i] * inv + src.right[i] * a;
  }
}

/** Peak amplitude of a block, per channel. */
export function blockPeak(block: AudioBlock): { left: number; right: number } {
  let l = 0;
  let r = 0;
  for (let i = 0; i < block.frames; i++) {
    const al = Math.abs(block.left[i]);
    const ar = Math.abs(block.right[i]);
    if (al > l) l = al;
    if (ar > r) r = ar;
  }
  return { left: l, right: r };
}

/** In-memory audio asset used by samplers and the sound library. */
export class AudioAsset {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRate: number;
  readonly name: string;

  constructor(name: string, sampleRate: number, left: Float32Array, right?: Float32Array) {
    this.name = name;
    this.sampleRate = sampleRate;
    this.left = left;
    this.right = right ?? left;
  }

  get frames(): number {
    return this.left.length;
  }

  get durationSeconds(): number {
    return this.frames / this.sampleRate;
  }

  get channels(): number {
    return this.left === this.right ? 1 : 2;
  }

  clone(): AudioAsset {
    return new AudioAsset(this.name, this.sampleRate, this.left.slice(), this.right.slice());
  }

  /** Returns a new asset spanning [startSample, endSample). */
  slice(startSample: number, endSample: number): AudioAsset {
    const from = Math.max(0, Math.floor(startSample));
    const to = Math.min(this.frames, Math.floor(endSample));
    return new AudioAsset(this.name, this.sampleRate, this.left.slice(from, to), this.right.slice(from, to));
  }

  reversed(): AudioAsset {
    const left = this.left.slice().reverse();
    const right = this.right.slice().reverse();
    return new AudioAsset(`${this.name} (rev)`, this.sampleRate, left, right);
  }
}
