import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { RssItem } from '../../domain/rss-item';
import { getErrorMessage, hasKind, isErr, makeErr, Result } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import { defaultWorkerLimits, isWorkerBusy, runPublicWorkerJob, runWorkerJob, WorkerBusy } from '../worker-job';
import { InvalidRssItem, parseRssFeed } from './rss-parsing';
import { RssResponse } from './rss-response';

export interface ParsedRssFeed {
  title: string;
  validItems: RssItem[];
  invalidItemCount: number;
  firstInvalidItems: InvalidRssItem[];
}

// Nobody waits for the scheduled check, and a feed refused by mistake
// means posts not sent, so it gets more time than the public jobs.
const scheduledWorkerLimits = { ...defaultWorkerLimits, timeoutMs: 30_000 };

export async function parseScheduledRssFeed(
  rssResponse: RssResponse,
  limits = scheduledWorkerLimits
): Promise<Result<ParsedRssFeed>> {
  const result = await runWorkerJob<RssFeedJobResult>(__filename, makeRssFeedJob(rssResponse), limits);

  return isErr(result) ? result : makeParsedRssFeed(result);
}

export async function parsePublicRssFeed(
  rssResponse: RssResponse,
  limits = defaultWorkerLimits
): Promise<Result<ParsedRssFeed> | WorkerBusy> {
  const result = await runPublicWorkerJob<RssFeedJobResult>(__filename, makeRssFeedJob(rssResponse), limits);

  return isErr(result) || isWorkerBusy(result) ? result : makeParsedRssFeed(result);
}

interface RssFeedJob {
  kind: 'RssFeedJob';
  xml: string;
  baseURL: string;
}

function makeRssFeedJob({ xml, baseURL }: RssResponse): RssFeedJob {
  return { kind: 'RssFeedJob', xml, baseURL: baseURL.toString() };
}

// URL objects don't survive the copy between threads; dates do.
interface RssFeedJobResult extends Omit<ParsedRssFeed, 'validItems'> {
  validItems: (Omit<RssItem, 'link'> & { link: string })[];
}

function makeParsedRssFeed(result: RssFeedJobResult): ParsedRssFeed {
  return { ...result, validItems: result.validItems.map((x) => ({ ...x, link: new URL(x.link) })) };
}

if (!isMainThread && hasKind(workerData, 'RssFeedJob')) {
  runRssFeedJob(workerData as RssFeedJob)
    .catch((error) => makeErr(si`Failed to ${runRssFeedJob.name}: ${getErrorMessage(error)}`))
    .then((result) => parentPort?.postMessage(result));
}

async function runRssFeedJob({ xml, baseURL }: RssFeedJob): Promise<Result<RssFeedJobResult>> {
  const rssFeed = await parseRssFeed({ kind: 'RssResponse', xml, baseURL: new URL(baseURL) });

  if (isErr(rssFeed)) {
    return rssFeed;
  }

  const { title, validItems, invalidItems } = rssFeed;

  return {
    title,
    validItems: validItems.map((x) => ({ ...x, link: x.link.toString() })),
    // A hostile feed can have hundreds of thousands of these, and the
    // main thread would have to copy them all.
    invalidItemCount: invalidItems.length,
    firstInvalidItems: invalidItems.slice(0, 2),
  };
}
