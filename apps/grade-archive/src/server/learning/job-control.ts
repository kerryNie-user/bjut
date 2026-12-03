export type ActiveJobState = 'running' | 'pausing' | 'paused' | 'cancelling';

/** Cooperative boundaries keep in-flight requests intact and stop new work. */
export class LearningJobControl {
  private readonly controller = new AbortController();
  private readonly waiters = new Set<() => void>();
  private pauseRequested = false;
  private active = 0;
  readonly signal = this.controller.signal;

  constructor(private readonly onState: (state: ActiveJobState) => void) {}

  private report() {
    this.onState(this.signal.aborted ? 'cancelling' : this.pauseRequested ? this.active > 0 ? 'pausing' : 'paused' : 'running');
  }

  async checkpoint(): Promise<void> {
    this.signal.throwIfAborted();
    while (this.pauseRequested && !this.signal.aborted) {
      await new Promise<void>((resolve) => this.waiters.add(resolve));
    }
    this.signal.throwIfAborted();
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    // Recheck after yielding: pause may have been requested in the same turn.
    do { await this.checkpoint(); } while (this.pauseRequested);
    this.signal.throwIfAborted();
    this.active++;
    try { return await operation(); }
    finally { this.active--; this.report(); }
  }

  pause() { this.pauseRequested = true; this.report(); }
  resume() {
    this.pauseRequested = false;
    this.report();
    this.wake();
  }
  cancel() {
    this.controller.abort();
    this.report();
    this.wake();
  }
  private wake() {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}
