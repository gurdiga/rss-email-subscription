import * as cheerio from 'cheerio';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { defaultWorkerLimits, runPublicWorkerJob, WorkerBusy } from '../app/worker-job';
import { attempt, getErrorMessage, hasKind, isErr, isNonEmptyString, makeErr, Result } from '../shared/lang';
import { si } from '../shared/string-utils';

export interface BlogPage {
  feedHrefs: string[];
  title: Result<string>;
}

export function parseBlogPageInWorker(
  html: string,
  limits = defaultWorkerLimits
): Promise<Result<BlogPage> | WorkerBusy> {
  const job: BlogPageJob = { kind: 'BlogPageJob', html };

  return runPublicWorkerJob<BlogPage>(__filename, job, limits);
}

interface BlogPageJob {
  kind: 'BlogPageJob';
  html: string;
}

export function parseBlogPage(html: string): Result<BlogPage> {
  const $ = attempt(() => cheerio.load(html));

  if (isErr($)) {
    return makeErr(si`Failed to parse HTML: ${$.reason}`);
  }

  const feedHrefs = getFeedHrefs($);

  if (isErr(feedHrefs)) {
    return feedHrefs;
  }

  return { feedHrefs, title: getPageTitle($) };
}

function getFeedHrefs($: cheerio.CheerioAPI): Result<string[]> {
  try {
    const rssLinkTypes = ['application/atom+xml', 'application/rss+xml'];
    const rssLinkSelectors = rssLinkTypes.map((type) => si`link[type="${type}"]`).join(',');
    const links = $(rssLinkSelectors);

    const linkHrefs = links
      .map((_index, link) => $(link).attr('href')?.trim())
      .toArray()
      .filter(isNonEmptyString);

    return linkHrefs;
  } catch (error) {
    return makeErr(si`Failed to parse HTML: ${getErrorMessage(error)}`);
  }
}

function getPageTitle($: cheerio.CheerioAPI): Result<string> {
  try {
    return $('head title').text();
  } catch (error) {
    return makeErr(si`Failed to parse HTML: ${getErrorMessage(error)}`);
  }
}

if (!isMainThread && hasKind(workerData, 'BlogPageJob')) {
  parentPort?.postMessage(parseBlogPage((workerData as BlogPageJob).html));
}
