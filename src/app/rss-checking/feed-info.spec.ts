import { expect } from 'chai';
import { RssItem } from '../../domain/rss-item';
import { makeErr } from '../../shared/lang';
import { makeFeedInfo } from './feed-info';

describe(makeFeedInfo.name, () => {
  const emptyFeed = { title: 'A blog', validItems: [], invalidItemCount: 0, firstInvalidItems: [] };

  it('returns the title and the first valid item', () => {
    const items = [{ title: 'New post' }, { title: 'Old post' }] as RssItem[];

    expect(makeFeedInfo({ ...emptyFeed, validItems: items })).to.deep.equal({
      title: 'A blog',
      mostRecentItem: items[0],
    });
  });

  it('tells a feed without items from one without valid items', () => {
    expect(makeFeedInfo(emptyFeed)).to.deep.equal(makeErr('No RSS items'));
    expect(makeFeedInfo({ ...emptyFeed, invalidItemCount: 1 })).to.deep.equal(makeErr('No valid RSS items'));
  });
});
