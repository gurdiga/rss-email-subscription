import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { RssItem } from '../../domain/rss-item';
import { isEmpty } from '../../shared/array-utils';
import { getErrorMessage, hasKind, isErr, makeErr, Result } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import { defaultWorkerLimits, isWorkerBusy, runPublicWorkerJob, WorkerBusy } from '../worker-job';
import { parseRssFeed } from './rss-parsing';
import { RssResponse } from './rss-response';

export interface FeedInfo {
  title: string;
  mostRecentItem: RssItem;
}

export async function makeFeedInfoInWorker(
  rssResponse: RssResponse,
  limits = defaultWorkerLimits
): Promise<Result<FeedInfo> | WorkerBusy> {
  const job: FeedInfoJob = {
    kind: 'FeedInfoJob',
    xml: rssResponse.xml,
    baseURL: rssResponse.baseURL.toString(),
  };
  const result = await runPublicWorkerJob<FeedInfoJobResult>(__filename, job, limits);

  if (isErr(result) || isWorkerBusy(result)) {
    return result;
  }

  const { title, mostRecentItem } = result;

  return { title, mostRecentItem: { ...mostRecentItem, link: new URL(mostRecentItem.link) } };
}

interface FeedInfoJob {
  kind: 'FeedInfoJob';
  xml: string;
  baseURL: string;
}

// URL objects don't survive the copy between threads; dates do.
interface FeedInfoJobResult {
  title: string;
  mostRecentItem: Omit<RssItem, 'link'> & { link: string };
}

if (!isMainThread && hasKind(workerData, 'FeedInfoJob')) {
  runFeedInfoJob(workerData as FeedInfoJob)
    .catch((error) => makeErr(si`Failed to ${runFeedInfoJob.name}: ${getErrorMessage(error)}`))
    .then((result) => parentPort?.postMessage(result));
}

async function runFeedInfoJob(job: FeedInfoJob): Promise<Result<FeedInfoJobResult>> {
  const rssFeed = await parseRssFeed({ kind: 'RssResponse', xml: job.xml, baseURL: new URL(job.baseURL) });

  if (isErr(rssFeed)) {
    return makeErr(si`Failed to ${parseRssFeed.name}: ${rssFeed.reason}`);
  }

  const { title, validItems, invalidItems } = rssFeed;

  if (isEmpty(validItems) && isEmpty(invalidItems)) {
    return makeErr('No RSS items');
  }

  const mostRecentItem = validItems[0];

  if (!mostRecentItem) {
    return makeErr('No valid RSS items');
  }

  return { title, mostRecentItem: { ...mostRecentItem, link: mostRecentItem.link.toString() } };
}
