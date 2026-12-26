/**
 * Undo/redo history.
 *
 * The history stores whole project snapshots rather than inverse operations.
 * A project is small (a few kilobytes of JSON) and snapshots make every edit
 * trivially reversible, including compound edits like "generate chord".
 *
 * To keep memory bounded the stack is capped and identical consecutive
 * snapshots are collapsed.
 */

export interface HistoryOptions {
  /** maximum number of snapshots kept */
  limit?: number;
  /** minimum gap in ms between two recorded snapshots */
  coalesceMs?: number;
}

export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private readonly limit: number;
  private readonly coalesceMs: number;
  private lastPush = 0;
  private present: T;

  constructor(present: T, options: HistoryOptions = {}) {
    this.present = present;
    this.limit = options.limit ?? 100;
    this.coalesceMs = options.coalesceMs ?? 250;
  }

  get current(): T {
    return this.present;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get depth(): number {
    return this.past.length;
  }

  /**
   * Records a new state. Rapid successive pushes within `coalesceMs` replace
   * the top of the stack instead of adding to it, so dragging a knob does not
   * produce a hundred undo steps.
   */
  push(next: T, options: { coalesce?: boolean } = {}): void {
    const now = Date.now();
    const shouldCoalesce =
      options.coalesce !== false &&
      this.coalesceMs > 0 &&
      now - this.lastPush < this.coalesceMs &&
      this.past.length > 0;

    if (!shouldCoalesce) {
      this.past.push(this.present);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.future.length = 0;
    this.present = next;
    this.lastPush = now;
  }

  /** Replaces the current state without recording history. */
  replace(next: T): void {
    this.present = next;
  }

  undo(): T | null {
    if (this.past.length === 0) return null;
    const previous = this.past.pop() as T;
    this.future.push(this.present);
    this.present = previous;
    this.lastPush = 0;
    return previous;
  }

  redo(): T | null {
    if (this.future.length === 0) return null;
    const next = this.future.pop() as T;
    this.past.push(this.present);
    this.present = next;
    this.lastPush = 0;
    return next;
  }

  clear(): void {
    this.past.length = 0;
    this.future.length = 0;
    this.lastPush = 0;
  }
}

/**
 * Structural clone that survives structured data without functions.
 * Used so a snapshot cannot be mutated by later edits.
 */
export function snapshot<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
