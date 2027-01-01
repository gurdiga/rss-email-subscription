import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { attempt, getErrorMessage, hasKind, isErr, makeErr, Result } from '../shared/lang';
import { si } from '../shared/string-utils';

export interface WorkerLimits {
  timeoutMs: number;
  maxOldGenerationSizeMb: number;
}

// Real items take at most 25 ms on a laptop. Parsing deeply nested
// markup is superlinear in every HTML parser tried: half a MiB of
// nested div elements takes about a minute. The heap cap sits under the
// container limits in docker-compose.yml.
export const defaultWorkerLimits: WorkerLimits = {
  timeoutMs: 5000,
  maxOldGenerationSizeMb: 192,
};

// Runs the job in a worker thread so that hostile input fails alone,
// with an Err, instead of blocking the event loop or exhausting the
// process heap. One worker at a time per process, whatever the job, so
// that their heaps don't add up.
//
// The worker file must post back a single Result.
export function runWorkerJob<R>(workerPath: string, job: object, limits: WorkerLimits): Promise<Result<R>> {
  // runWorker resolves with an Err rather than rejecting; the catch is
  // a backstop for whatever it misses. It also keeps the queue usable:
  // a rejected queue would skip every later .then, failing every job
  // after it until restart.
  const run = queue
    .then(() => runWorker<R>(workerPath, job, limits))
    .catch((error) => makeErr(si`Worker failed unexpectedly: ${getErrorMessage(error)}`));

  queue = run;

  return run;
}

let queue: Promise<unknown> = Promise.resolve();

export interface WorkerBusy {
  kind: 'WorkerBusy';
}

export function isWorkerBusy(value: unknown): value is WorkerBusy {
  return hasKind(value, 'WorkerBusy');
}

// For jobs that an anonymous caller can start: without a cap, hostile
// ones would pile up, each holding the worker until its timeout. The
// count includes the running one, so the last one admitted is done
// within this many timeouts, plus any item jobs ahead of it. With two
// fetches of up to 15 s, that stays under nginx's default
// proxy_read_timeout of 60 s.
export const maxPublicJobs = 4;

export async function runPublicWorkerJob<R>(
  workerPath: string,
  job: object,
  limits: WorkerLimits
): Promise<Result<R> | WorkerBusy> {
  if (publicJobCount >= maxPublicJobs) {
    return { kind: 'WorkerBusy' };
  }

  publicJobCount++;

  try {
    return await runWorkerJob<R>(workerPath, job, limits);
  } finally {
    publicJobCount--;
  }
}

let publicJobCount = 0;

function runWorker<R>(workerPath: string, job: object, limits: WorkerLimits): Promise<Result<R>> {
  return new Promise((resolve) => {
    const worker = attempt(
      () =>
        new Worker(workerPath, {
          workerData: job,
          resourceLimits: { maxOldGenerationSizeMb: limits.maxOldGenerationSizeMb },
          execArgv: isTypeScript ? ['--require', 'ts-node/register'] : process.execArgv,
        })
    );

    if (isErr(worker)) {
      resolve(makeErr(si`Failed to start the worker: ${worker.reason}`));
      return;
    }

    let isDone = false;

    const finish = (result: Result<R>) => {
      if (isDone) {
        return;
      }

      isDone = true;
      clearTimeout(timer);

      // Only once it has exited, so that the next queued worker doesn't
      // overlap it.
      worker.terminate().then(
        () => resolve(result),
        () => resolve(result)
      );
    };

    const timer = setTimeout(() => finish(makeErr(si`Timed out after ${limits.timeoutMs} ms`)), limits.timeoutMs);

    worker.once('message', (result: Result<R>) => finish(result));
    worker.once('error', (error) => finish(makeErr(si`Worker failed: ${getErrorMessage(error)}`)));
    worker.once('exit', (code) => finish(makeErr(si`Worker exited with code ${code}`)));
  });
}

// Under mocha or the ts-node CLI the modules are TypeScript, which a
// worker can't load without ts-node; in the image they are the compiled
// JavaScript in dist. Not the parent's execArgv then: under the ts-node
// CLI it holds ts-node's own script and arguments, which would start
// the worker as that script instead.
const isTypeScript = path.extname(__filename) === '.ts';
