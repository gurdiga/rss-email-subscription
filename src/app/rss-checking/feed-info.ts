import { RssItem } from '../../domain/rss-item';
import { isEmpty } from '../../shared/array-utils';
import { isErr, makeErr, Result } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import { isWorkerBusy, WorkerBusy } from '../worker-job';
import { makeCappedFetch } from './fetch';
import { ParsedRssFeed, parsePublicRssFeed } from './rss-feed-worker';
import { fetchRss, interactiveFeedMaxBytes } from './rss-response';

interface FeedInfo {
  title: string;
  mostRecentItem: RssItem;
}

export async function getFeedInfo(url: URL): Promise<Result<FeedInfo> | WorkerBusy> {
  const rssResponse = await fetchRss(url, makeCappedFetch(interactiveFeedMaxBytes));

  if (isErr(rssResponse)) {
    return makeErr(si`Failed to ${fetchRss.name}: ${rssResponse.reason}`);
  }

  const rssFeed = await parsePublicRssFeed(rssResponse);

  if (isWorkerBusy(rssFeed)) {
    return rssFeed;
  }

  if (isErr(rssFeed)) {
    return makeErr(si`Failed to ${parsePublicRssFeed.name}: ${rssFeed.reason}`);
  }

  return makeFeedInfo(rssFeed);
}

export function makeFeedInfo({ title, validItems, invalidItemCount }: ParsedRssFeed): Result<FeedInfo> {
  if (isEmpty(validItems) && invalidItemCount === 0) {
    return makeErr('No RSS items');
  }

  const mostRecentItem = validItems[0];

  if (!mostRecentItem) {
    return makeErr('No valid RSS items');
  }

  return { title, mostRecentItem };
}
