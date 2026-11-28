interface WaitingJob {
  start: () => void;
  clear: () => void;
}

export class QueueUnavailableError extends Error {
  readonly statusCode = 429;

  constructor(readonly code: 'QUEUE_FULL' | 'QUEUE_TIMEOUT') {
    super(code === 'QUEUE_FULL' ? 'The upload queue is full' : 'The upload queue wait timed out');
  }
}

export class SerialQueue {
  private running = false;
  private readonly waiting: WaitingJob[] = [];

  constructor(private readonly maxPending = 8, private readonly waitMs = 30_000) {}

  run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!this.running) return this.execute(job);
    if (this.waiting.length >= this.maxPending) {
      return Promise.reject(new QueueUnavailableError('QUEUE_FULL'));
    }
    return new Promise<T>((resolve, reject) => {
      const remove = () => {
        const index = this.waiting.indexOf(entry);
        if (index < 0) return false;
        this.waiting.splice(index, 1);
        entry.clear();
        return true;
      };
      const onAbort = () => {
        if (remove()) reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        if (remove()) reject(new QueueUnavailableError('QUEUE_TIMEOUT'));
      }, this.waitMs);
      const entry: WaitingJob = {
        start: () => void this.execute(job).then(resolve, reject),
        clear: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      this.waiting.push(entry);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async execute<T>(job: () => Promise<T>): Promise<T> {
    this.running = true;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) {
        next.clear();
        next.start();
      } else {
        this.running = false;
      }
    }
  }
}
