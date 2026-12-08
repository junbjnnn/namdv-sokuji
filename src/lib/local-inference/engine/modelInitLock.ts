/**
 * Serializes heavy local-model worker initializations (ASR / Translation / TTS)
 * so only one ONNX/WebGPU/WASM model allocates staging buffers and compiles
 * GPU shaders at a time.
 *
 * Loading 4–6 workers concurrently in Both mode spikes peak memory 2–3× above
 * steady-state size and causes severe swap thrashing / browser freezes on
 * 16 GB unified-memory machines. Running initializations one after another
 * keeps peak RAM bounded while preserving immediate cancellation on dispose.
 */

export interface SerializedInitOptions {
  /** Checked when the slot is acquired; true aborts without running `fn`. */
  isCancelled: () => boolean;
  /** Optional signal that rejects this waiter immediately while queued. */
  onCancel?: (listener: () => void) => () => void;
}

let tail: Promise<void> = Promise.resolve();

/**
 * Run `fn` exclusively with respect to other local model initializations.
 * If `isCancelled()` becomes true while waiting in line, rejects immediately
 * with `Error('disposed')` and skips `fn` once its turn arrives.
 */
export function runSerializedModelInit<T>(
  fn: () => Promise<T>,
  options: SerializedInitOptions,
): Promise<T> {
  if (options.isCancelled()) {
    return Promise.reject(new Error('disposed'));
  }

  const prev = tail;
  let releaseSlot!: () => void;
  const slotDone = new Promise<void>((resolve) => {
    releaseSlot = resolve;
  });
  tail = slotDone;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let offCancel: (() => void) | undefined;

    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      offCancel?.();
      offCancel = undefined;
      cb();
    };

    if (options.onCancel) {
      offCancel = options.onCancel(() => {
        finish(() => reject(new Error('disposed')));
      });
    }

    void prev.then(async () => {
      if (settled || options.isCancelled()) {
        releaseSlot();
        finish(() => reject(new Error('disposed')));
        return;
      }
      // Once this init owns the active slot, let fn() handle its own disposal
      // cleanly so releaseSlot() waits until worker teardown completes.
      offCancel?.();
      offCancel = undefined;
      try {
        const result = await fn();
        finish(() => resolve(result));
      } catch (error) {
        finish(() => reject(error));
      } finally {
        releaseSlot();
      }
    });
  });
}
