import { expect } from 'chai';
import { AppEnv } from '../../api/init-app';
import { AppSettings } from '../../domain/app-settings';
import { AppStorage } from '../../domain/storage';
import { makePath } from '../../shared/path-utils';
import { si } from '../../shared/string-utils';
import {
  makeTestAccountId,
  makeTestFeed,
  makeTestStorageFromSnapshot,
  purgeTestStorageFromSnapshot,
} from '../../shared/test-utils';
import { checkRss, makeAlertEmailContent } from './index';
import { getFeedInboxStorageKey } from './new-item-recording';

describe(checkRss.name, function () {
  // Parsing starts a worker, which loads ts-node first.
  this.timeout(30_000);

  const accountId = makeTestAccountId();
  const feed = makeTestFeed({ url: 'https://example.com/feed.xml' });
  const originalFetch = globalThis.fetch;
  let storage: AppStorage;

  beforeEach(() => {
    storage = makeTestStorageFromSnapshot({});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    purgeTestStorageFromSnapshot();
  });

  it('records the most recent item on the first check', async () => {
    stubFetch(si`<rss version="2.0"><channel><title>A blog</title>
      <item><title>Old post</title><link>/old.html</link><pubDate>2026-12-01T00:00:00Z</pubDate></item>
      <item><title>New post</title><link>/new.html</link><pubDate>2026-12-02T00:00:00Z</pubDate></item>
    </channel></rss>`);

    expect(await check()).to.equal(0);

    const [itemFile, ...otherFiles] = storage.listItems(getFeedInboxStorageKey(accountId, feed.id)) as string[];
    const item = storage.loadItem(makePath(getFeedInboxStorageKey(accountId, feed.id), itemFile!));

    expect(otherFiles).to.deep.equal([]);
    expect(item).to.include({ title: 'New post', link: 'https://example.com/new.html' });
  });

  it('fails on invalid XML without recording anything', async () => {
    stubFetch('<rss>');

    expect(await check()).to.equal(1);
    expect(storage.hasItem(getFeedInboxStorageKey(accountId, feed.id))).to.be.false;
  });

  function stubFetch(xml: string) {
    globalThis.fetch = async (url) =>
      String(url).endsWith('/robots.txt')
        ? new Response('', { status: 404 })
        : new Response(xml, { status: 200, statusText: 'OK', headers: { 'content-type': 'text/xml' } });
  }

  function check() {
    return checkRss(accountId, feed, storage, {} as AppEnv, {} as AppSettings);
  }
});

describe(makeAlertEmailContent.name, () => {
  const feed = makeTestFeed({
    displayName: 'My Feed',
    url: 'https://example.com/feed.xml',
  });

  it('includes the feed display name and URL', () => {
    const { htmlBody } = makeAlertEmailContent(feed);

    expect(htmlBody).to.contain('My Feed');
    expect(htmlBody).to.contain('https://example.com/feed.xml');
  });

  it('escapes the feed display name and URL', () => {
    const hostileFeed = makeTestFeed({
      displayName: '<b>x</b>',
      url: 'https://example.com/feed.xml?a=1&b=2',
    });

    const { htmlBody } = makeAlertEmailContent(hostileFeed);

    expect(htmlBody).to.contain('<b>&lt;b&gt;x&lt;/b&gt;</b>');
    expect(htmlBody).to.contain('<pre>https://example.com/feed.xml?a=1&amp;b=2</pre>');
  });
});
