import { expect } from 'chai';
import { maxPublicJobs, runPublicWorkerJob } from '../app/worker-job';
import { makeAppError, makeInputError, makeSuccess } from '../shared/api-response';
import { makeErr } from '../shared/lang';
import { App } from './init-app';
import { checkFeedUrl, makeBlogFeedHttpUrl, makeBlogUrl } from './feeds';
import { workerBusyMessage } from './worker-busy-message';

describe(makeBlogFeedHttpUrl.name, () => {
  it('fails', () => {
    const blogUrl = new URL('http://test.com');
    const fieldName = 'url';

    let result = makeBlogFeedHttpUrl('feed.xml', blogUrl, fieldName);
    expect(result, JSON.stringify(result)).to.deep.equal(new URL('http://test.com/feed.xml'));

    result = makeBlogFeedHttpUrl('/feed.xml', blogUrl, fieldName);
    expect(result, JSON.stringify(result)).to.deep.equal(new URL('http://test.com/feed.xml'));

    result = makeBlogFeedHttpUrl('//test.com/feed.xml', blogUrl, fieldName);
    expect(result, JSON.stringify(result)).to.deep.equal(new URL('http://test.com/feed.xml'));

    result = makeBlogFeedHttpUrl('http://test.com/feed.xml', blogUrl, fieldName);
    expect(result, JSON.stringify(result)).to.deep.equal(new URL('http://test.com/feed.xml'));
  });
});

describe(makeBlogUrl.name, () => {
  it('prepends https:// to URLs if it’s missing', () => {
    expect(makeBlogUrl('google.com')).to.deep.equal(new URL('https://google.com'));
    expect(makeBlogUrl('https://one.com')).to.deep.equal(new URL('https://one.com'));
    expect(makeBlogUrl('http://unsecure.com')).to.deep.equal(new URL('http://unsecure.com'));
  });

  it('does not accept IPs and localhost', () => {
    expect(makeBlogUrl('localhost')).to.deep.equal(makeErr('No messing around'));
    expect(makeBlogUrl('https://95.65.96.65')).to.deep.equal(makeErr('Please use a domain name'));
  });
});

describe(checkFeedUrl.name, function () {
  // Parsing starts a worker, which loads ts-node first.
  this.timeout(30_000);

  const originalFetch = globalThis.fetch;
  const html = '<title>A blog</title><link type="application/rss+xml" href="/feed.xml">';

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns the feed URL and the title of a blog page', async () => {
    stubFetch(html);

    expect(await check()).to.deep.equal(
      makeSuccess('OK', {}, { blogTitle: 'A blog', feedUrl: 'https://example.com/feed.xml', isFeedUrl: false })
    );
  });

  it('returns an input error when the page body fails to download', async () => {
    stubFetch(
      new ReadableStream({
        pull: (controller) => controller.error(new Error('Connection reset')),
      })
    );

    expect(await check()).to.deep.equal(makeInputError('Could not load that blog. 🤔', 'blogUrl'));
  });

  it('returns an input error for a page that takes too long to parse', async () => {
    stubFetch('<div>'.repeat((256 * 1024) / 5));

    expect(await check()).to.deep.equal(makeInputError('Could not read that blog. 🤔', 'blogUrl'));
  });

  it('asks to try again, for pages and feeds, when too many jobs are waiting', async () => {
    const limits = { timeoutMs: 1000, maxOldGenerationSizeMb: 64 };
    const jobs = Array.from({ length: maxPublicJobs }, () => runPublicWorkerJob('/missing-worker.js', {}, limits));

    stubFetch(html);
    const pageResponse = check();

    stubFetch('<rss/>', 'application/rss+xml');
    const feedResponse = check();

    expect(await pageResponse).to.deep.equal(makeAppError(workerBusyMessage));
    expect(await feedResponse).to.deep.equal(makeAppError(workerBusyMessage));
    await Promise.all(jobs);
  });

  function stubFetch(body: string | ReadableStream, contentType = 'text/html') {
    globalThis.fetch = async () =>
      new Response(body, { status: 200, statusText: 'OK', headers: { 'content-type': contentType } });
  }

  function check() {
    return checkFeedUrl('test-req-id', { blogUrl: 'https://example.com' }, {}, {}, {} as App, async () => ({}));
  }
});
