import { isErr, makeErr, Result } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import { isWorkerBusy, WorkerBusy } from '../worker-job';
import { FeedInfo, makeFeedInfoInWorker } from './feed-info-worker';
import { makeCappedFetch } from './fetch';
import { fetchRss, interactiveFeedMaxBytes } from './rss-response';

export async function getFeedInfo(url: URL): Promise<Result<FeedInfo> | WorkerBusy> {
  const rssResponse = await fetchRss(url, makeCappedFetch(interactiveFeedMaxBytes));

  if (isErr(rssResponse)) {
    return makeErr(si`Failed to ${fetchRss.name}: ${rssResponse.reason}`);
  }

  const feedInfo = await makeFeedInfoInWorker(rssResponse);

  if (isWorkerBusy(feedInfo)) {
    return feedInfo;
  }

  if (isErr(feedInfo)) {
    return makeErr(si`Failed to ${makeFeedInfoInWorker.name}: ${feedInfo.reason}`);
  }

  return feedInfo;
}
