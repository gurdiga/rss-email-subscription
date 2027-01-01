import { expect } from 'chai';
import { isErr, makeErr } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import { measureLongestTickGap } from '../../shared/test-utils';
import { defaultWorkerLimits } from '../worker-job';
import { makeFeedInfoInWorker } from './feed-info-worker';
import { RssResponse } from './rss-response';

describe(makeFeedInfoInWorker.name, function () {
  // Each worker loads ts-node before it starts, which takes a second or
  // two.
  this.timeout(30_000);

  const oldItem = makeItemXml('Old post', '/old.html', '2026-12-01T00:00:00.000Z');
  const newItem = makeItemXml('New post', '/new.html', '2026-12-02T00:00:00.000Z');
  const feedInfo = {
    title: 'A blog',
    mostRecentItem: {
      title: 'New post',
      content: '<p>Some content</p>',
      author: 'Anonymous Coward',
      pubDate: new Date('2026-12-02T00:00:00.000Z'),
      link: new URL('https://example.com/new.html'),
      guid: 'https://example.com/new.html',
    },
  };

  it('returns the feed title and the most recent item', async () => {
    const result = await makeFeedInfoInWorker(makeResponse(makeFeedXml('A blog', oldItem + newItem)));

    expect(result).to.deep.equal(feedInfo);
  });

  it('returns an Err for a feed without valid items', async () => {
    expect(await makeFeedInfoInWorker(makeResponse(makeFeedXml('A blog', '')))).to.deep.equal(makeErr('No RSS items'));
    expect(await makeFeedInfoInWorker(makeResponse(makeFeedXml('A blog', '<item/>')))).to.deep.equal(
      makeErr('No valid RSS items')
    );
  });

  it('returns an Err for invalid XML', async () => {
    const result = await makeFeedInfoInWorker(makeResponse('<rss>'));

    expect(isErr(result) && result.reason).to.match(/^Failed to parseRssFeed: Invalid XML: /);
  });

  // The cap is interactiveFeedMaxBytes. All of these take over half a
  // minute to parse.
  const size = 1024 * 1024 - 1024;
  const hostileFeeds = {
    'escaped unclosed tags': makeFeedXml('x', makeDescriptionXml('&lt;'.repeat(size / 4))),
    'unclosed tags in CDATA': makeFeedXml('x', makeDescriptionXml(makeCdata('<'.repeat(size)))),
    'unclosed block tags in CDATA': makeFeedXml('x', makeDescriptionXml(makeCdata('x<div'.repeat(size / 5)))),
    'a long blank title and many items': makeFeedXml(makeCdata(' '.repeat(size / 2)), '<item/>'.repeat(size / 2 / 7)),
  };

  for (const [name, xml] of Object.entries(hostileFeeds)) {
    it(si`times out on ${name} without blocking this thread, and reads the next feed`, async () => {
      const limits = { ...defaultWorkerLimits, timeoutMs: 1500 };

      const { result, longestGapMs } = await measureLongestTickGap(() =>
        makeFeedInfoInWorker(makeResponse(xml), limits)
      );

      expect(isErr(result) && result.reason).to.equal('Timed out after 1500 ms');
      expect(longestGapMs).to.be.below(100);
      expect(await makeFeedInfoInWorker(makeResponse(makeFeedXml('A blog', newItem)))).to.deep.equal(feedInfo);
    });
  }

  function makeResponse(xml: string): RssResponse {
    return { kind: 'RssResponse', xml, baseURL: new URL('https://example.com/feed.xml') };
  }

  function makeFeedXml(title: string, items: string): string {
    return si`<rss version="2.0"><channel><title>${title}</title>${items}</channel></rss>`;
  }

  function makeItemXml(title: string, link: string, pubDate: string): string {
    const description = makeCdata('<p>Some content</p>');

    return (
      si`<item><title>${title}</title><link>${link}</link><pubDate>${pubDate}</pubDate>` +
      si`<description>${description}</description></item>`
    );
  }

  function makeDescriptionXml(description: string): string {
    return si`<item><title>x</title><description>${description}</description></item>`;
  }

  function makeCdata(text: string): string {
    return si`<![CDATA[${text}]]>`;
  }
});
