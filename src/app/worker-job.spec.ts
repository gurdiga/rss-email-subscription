import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { isErr } from '../shared/lang';
import { defaultWorkerLimits, isWorkerBusy, maxPublicJobs, runPublicWorkerJob, runWorkerJob } from './worker-job';

describe('worker jobs', function () {
  // Each worker loads ts-node before it starts, which takes a second or
  // two.
  this.timeout(30_000);

  let dir: string;
  let workerPath: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'worker-job-spec-'));
    workerPath = path.join(dir, 'worker.js');
    writeFileSync(
      workerPath,
      `
        const { parentPort, workerData } = require('node:worker_threads');
        if (workerData.fails) throw new Error('Oops');
        setTimeout(() => parentPort.postMessage('Done'), 100);
      `
    );
  });

  after(() => rmSync(dir, { recursive: true }));

  it('refuses public jobs over the cap at once, but never the other ones', async () => {
    const publicJobs = Array.from({ length: maxPublicJobs }, () => runPublic());

    expect(isWorkerBusy(await runPublic())).to.be.true;

    const otherJob = runOther();
    const results = await Promise.all([...publicJobs, otherJob]);

    expect(results.filter((x) => isErr(x) || isWorkerBusy(x))).to.deep.equal([]);
  });

  it('runs one worker at a time across both kinds of jobs', async () => {
    let startedCount = 0;
    let liveCount = 0;
    let maxLiveCount = 0;

    const onWorker = (worker: Worker) => {
      startedCount++;
      liveCount++;
      maxLiveCount = Math.max(maxLiveCount, liveCount);
      worker.once('exit', () => liveCount--);
    };

    process.on('worker', onWorker);

    try {
      await Promise.all([runPublic(), runOther(), runPublic()]);
    } finally {
      process.off('worker', onWorker);
    }

    expect(startedCount).to.equal(3);
    expect(maxLiveCount).to.equal(1);
  });

  it('accepts public jobs again after failed ones', async () => {
    const failures = await Promise.all(Array.from({ length: maxPublicJobs }, () => runPublic({ fails: true })));

    expect(failures.every((x) => isErr(x) && x.reason === 'Worker failed: Oops')).to.be.true;
    expect(await runPublic()).to.equal('Done');
  });

  function runPublic(job = {}) {
    return runPublicWorkerJob<string>(workerPath, job, defaultWorkerLimits);
  }

  function runOther() {
    return runWorkerJob<string>(workerPath, {}, defaultWorkerLimits);
  }
});
