import { expect } from 'chai';
import { isErr } from '../shared/lang';
import { si } from '../shared/string-utils';
import { measureLongestTickGap } from '../shared/test-utils';
import { defaultWorkerLimits } from '../app/worker-job';
import { parseBlogPage, parseBlogPageInWorker } from './blog-page-worker';

describe(parseBlogPage.name, () => {
  it('returns "href"s from all the feed <link>s in HTML', () => {
    const html = si`
    <html lang="en">
      <head>
        <meta charset="utf-8">

        <!-- the XML below is uppercased on purpose, to make sure this is found -->
        <link type="application/atom+XML" rel="alternate" href="/feed.xml" />
        <link type="application/atom+xml" rel="alternate" href="/feed-2.xml" />
        <link type="application/atom+xml" rel="alternate" href="https://www.youtube.com/feeds/videos.xml?channel_id=UChFaTFPk7FVsI3Xi30tLS8Q" />
      </head>
      <body>Somebody!</body>
    </html>
    `;

    expect(parseFeedHrefs(html)).to.deep.equal([
      '/feed.xml',
      '/feed-2.xml',
      'https://www.youtube.com/feeds/videos.xml?channel_id=UChFaTFPk7FVsI3Xi30tLS8Q',
    ]);
  });

  it('trims the "href"', () => {
    const html = si`<link type="application/atom+XML" rel="alternate" href="
    /feed.xml " />`;

    expect(parseFeedHrefs(html)).to.deep.equal(['/feed.xml']);
  });

  it('returns [] when no <link> found', () => {
    const html = '<html>Valid HTML!</html>';

    expect(parseFeedHrefs(html)).to.deep.equal([]);
  });

  it('ignores <link>s with empty or missing "ref"', () => {
    expect(
      parseFeedHrefs(si`
        <html>
          Valid HTML!
          <link type="application/atom+xml" rel="alternate" />
        </html>`)
    ).to.deep.equal([]);

    expect(
      parseFeedHrefs(si`
        <html>
          Valid HTML!
          <link type="application/atom+xml" ref="" rel="alternate" />
        </html>`)
    ).to.deep.equal([]);

    expect(
      parseFeedHrefs(si`
        <html>
          Valid HTML!
          <link type="application/atom+xml" ref="
          " rel="alternate" />
        </html>`)
    ).to.deep.equal([]);
  });

  it('returns the page title', () => {
    const html =
      '<html><head><title>A blog &amp; more</title></head><body><svg><title>An icon</title></svg></body></html>';

    expect(parseBlogPage(html)).to.deep.equal({ feedHrefs: [], title: 'A blog & more' });
  });

  function parseFeedHrefs(html: string) {
    const blogPage = parseBlogPage(html);

    return isErr(blogPage) ? blogPage : blogPage.feedHrefs;
  }
});

describe(parseBlogPageInWorker.name, function () {
  // Each worker loads ts-node before it starts, which takes a second or
  // two.
  this.timeout(30_000);

  const html = si`
    <html>
      <head>
        <title>A blog</title>
        <link type="application/rss+xml" rel="alternate" href="/feed.xml">
      </head>
    </html>`;

  it('returns what parseBlogPage returns', async () => {
    expect(await parseBlogPageInWorker(html)).to.deep.equal({ feedHrefs: ['/feed.xml'], title: 'A blog' });
  });

  it('times out on a hostile page without blocking this thread, and parses the next one', async () => {
    const nestedPage = '<div>'.repeat((256 * 1024) / 5);
    const limits = { ...defaultWorkerLimits, timeoutMs: 1500 };

    const { result, longestGapMs } = await measureLongestTickGap(() => parseBlogPageInWorker(nestedPage, limits));

    expect(isErr(result) && result.reason).to.equal('Timed out after 1500 ms');
    expect(longestGapMs).to.be.below(100);
    expect(await parseBlogPageInWorker(html)).to.deep.equal({ feedHrefs: ['/feed.xml'], title: 'A blog' });
  });
});
