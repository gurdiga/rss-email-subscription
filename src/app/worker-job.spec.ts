import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isErr } from '../shared/lang';
import { defaultWorkerLimits, isWorkerBusy, maxPublicJobs, runPublicWorkerJob, runWorkerJob } from './worker-job';

describe('worker jobs', function () {
  // Each worker loads ts-node before it starts, which takes a second or
  // two.
  this.timeout(30_000);

  interface TimeSpan {
    start: number;
    end: number;
  }

  let dir: string;
  let workerPath: string;

  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'worker-job-spec-'));
    workerPath = path.join(dir, 'worker.js');
    writeFileSync(
      workerPath,
      `
        const { parentPort, workerData } = require('node:worker_threads');
        const start = Date.now();

        if (workerData.fails) throw new Error('Oops');
        setTimeout(() => parentPort.postMessage({ start, end: Date.now() }), 100);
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
    const results = (await Promise.all([runPublic(), runOther(), runPublic()])) as TimeSpan[];

    expect(results[1]!.start).to.be.at.least(results[0]!.end);
    expect(results[2]!.start).to.be.at.least(results[1]!.end);
  });

  it('accepts public jobs again after failed ones', async () => {
    const failures = await Promise.all(Array.from({ length: maxPublicJobs }, () => runPublic({ fails: true })));

    expect(failures.every((x) => isErr(x) && x.reason === 'Worker failed: Oops')).to.be.true;
    expect(await runPublic()).to.have.keys('start', 'end');
  });

  function runPublic(job = {}) {
    return runPublicWorkerJob<TimeSpan>(workerPath, job, defaultWorkerLimits);
  }

  function runOther() {
    return runWorkerJob<TimeSpan>(workerPath, {}, defaultWorkerLimits);
  }
});
