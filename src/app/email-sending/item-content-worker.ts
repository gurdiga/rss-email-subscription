import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { FeedEmailBodySpec, FeedEmailSubjectSpec } from '../../domain/feed';
import { hasKind, Result } from '../../shared/lang';
import { defaultWorkerLimits, runWorkerJob } from '../worker-job';
import { ItemContentSource, ItemEmailContent, makeItemEmailContent } from './email-content';

// Not capped like the public jobs: in email delivery, a refused job
// would be a post not sent.
export function makeItemEmailContentInWorker(
  item: ItemContentSource,
  emailBodySpec: FeedEmailBodySpec,
  emailSubjectSpec: FeedEmailSubjectSpec,
  limits = defaultWorkerLimits
): Promise<Result<ItemEmailContent>> {
  const job: ItemContentJob = {
    kind: 'ItemContentJob',
    title: item.title,
    content: item.content,
    link: item.link.toString(),
    emailBodySpec,
    emailSubjectSpec,
  };

  return runWorkerJob<ItemEmailContent>(__filename, job, limits);
}

interface ItemContentJob {
  kind: 'ItemContentJob';
  title: string;
  content: string;
  link: string;
  emailBodySpec: FeedEmailBodySpec;
  emailSubjectSpec: FeedEmailSubjectSpec;
}

if (!isMainThread && hasKind(workerData, 'ItemContentJob')) {
  const job = workerData as ItemContentJob;
  const item: ItemContentSource = { title: job.title, content: job.content, link: new URL(job.link) };

  parentPort?.postMessage(makeItemEmailContent(item, job.emailBodySpec, job.emailSubjectSpec));
}
