/**
 * Fixed-capacity ring buffer to guarantee bounded frontend memory usage
 * for high-volume Network and Console streams.
 */
export class RingBuffer<T> {
  private readonly items: T[] = [];
  private dropped = 0;

  constructor(public readonly capacity: number = 500) {
    if (capacity < 1) {
      throw new Error('RingBuffer capacity must be >= 1');
    }
  }

  push(item: T): void {
    if (this.items.length >= this.capacity) {
      this.items.shift();
      this.dropped += 1;
    }
    this.items.push(item);
  }

  replaceAll(nextItems: T[]): void {
    this.items.length = 0;
    this.dropped = 0;
    for (const item of nextItems) {
      this.push(item);
    }
  }

  clear(): void {
    this.items.length = 0;
    this.dropped = 0;
  }

  toArray(): T[] {
    return this.items.slice();
  }

  get length(): number {
    return this.items.length;
  }

  get droppedCount(): number {
    return this.dropped;
  }
}
