/**
 * Block span for eth_getLogs that adapts to an unknown provider limit: halve on any error, and after
 * a run of successes grow halfway toward the smallest span that last failed (or double while no
 * span has failed). The failing ceiling is forgotten after a long run of successes, so a limit
 * that was raised gets found again.
 */
export class AdaptiveChunk {
  private size: bigint;
  private ceiling: bigint;
  private streak = 0;
  private sinceFailure = 0;

  constructor(
    readonly min: bigint,
    readonly max: bigint,
    initial: bigint = max,
    private readonly growAfter = 3,
    private readonly forgetAfter = 500,
  ) {
    this.size = initial < min ? min : initial > max ? max : initial;
    this.ceiling = max + 1n;
  }

  get current(): bigint {
    return this.size;
  }

  atMinimum(): boolean {
    return this.size <= this.min;
  }

  success(): void {
    this.streak += 1;
    this.sinceFailure += 1;
    if (this.sinceFailure >= this.forgetAfter) {
      this.ceiling = this.max + 1n;
      this.sinceFailure = 0;
    }
    if (this.streak < this.growAfter) return;
    this.streak = 0;
    const target = this.ceiling > this.max ? this.size * 2n : this.size + (this.ceiling - this.size) / 2n;
    const capped = target > this.max ? this.max : target;
    if (capped > this.size && capped < this.ceiling) this.size = capped;
  }

  /** `span` is the window that failed when it was shorter than the current size (clipped at a bound). */
  failure(span: bigint = this.size): void {
    this.streak = 0;
    this.sinceFailure = 0;
    const failed = span < this.size ? span : this.size;
    // A failure at the minimum says nothing about the span limit.
    if (failed > this.min && failed < this.ceiling) this.ceiling = failed;
    const half = failed / 2n;
    this.size = half < this.min ? this.min : half;
  }
}

export type Direction = "forward" | "backward";

/** The next inclusive window of at most `size` blocks from `cursor` toward `bound`. */
export function nextWindow(direction: Direction, cursor: bigint, bound: bigint, size: bigint): [bigint, bigint] {
  if (direction === "forward") {
    const to = cursor + size - 1n;
    return [cursor, to > bound ? bound : to];
  }
  const from = cursor - size + 1n;
  return [from < bound ? bound : from, cursor];
}
