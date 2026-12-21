import { expect } from 'chai';
import { makeErr } from '../shared/lang';
import { makeFeedId, FeedId, isReservedFeedId, maxFeedIdLength } from './feed-id';
import { makeTestFeedId } from '../shared/test-utils';
import { reservedFeedIds } from './reserved-feed-ids';
import { si } from '../shared/string-utils';

describe(makeFeedId.name, () => {
  it('returns a FeedId value when looks like an email local part', () => {
    expect(makeFeedId('abcd')).to.deep.equal(<FeedId>{ kind: 'FeedId', value: 'abcd' });
  });

  it('returns an Err value when not OK', () => {
    expect(makeFeedId(42)).to.deep.equal(makeErr('Feed ID is not a string', 'id'));
    expect(makeFeedId(null)).to.deep.equal(makeErr('Feed ID is missing', 'id'));
    expect(makeFeedId(undefined)).to.deep.equal(makeErr('Feed ID is missing', 'id'));
    expect(makeFeedId('')).to.deep.equal(makeErr('Feed ID is missing', 'id'));
    expect(makeFeedId('  ')).to.deep.equal(makeErr('Feed ID is missing', 'id'));

    const badStrings: string[] = ['This is not OK', '+abc', '<abc>', 'ab}c', 'abc;'];

    for (const badString of badStrings) {
      expect(makeFeedId(badString)).to.deep.equal(
        makeErr(si`Only letters, digits, "-", and "_" are allowed, but got "${badString}"`, 'id')
      );
    }
  });

  it('imposes length limits', () => {
    expect(makeFeedId('ab')).to.deep.equal(makeErr('Feed ID needs to be at least 3 characters', 'id'));
    expect(makeFeedId('x'.repeat(maxFeedIdLength + 1))).to.deep.equal(
      makeErr('Feed ID needs to be max 64 characters', 'id')
    );
  });
});

describe(isReservedFeedId.name, () => {
  it('matches the whole ID, in any case', () => {
    expect(isReservedFeedId(makeTestFeedId('hello'))).to.equal(true);
    expect(isReservedFeedId(makeTestFeedId('Hello'))).to.equal(true);
    expect(isReservedFeedId(makeTestFeedId('hello-world'))).to.equal(false);
  });

  it('ignores separators', () => {
    expect(isReservedFeedId(makeTestFeedId('no-reply'))).to.equal(true);
    expect(isReservedFeedId(makeTestFeedId('Post_Master'))).to.equal(true);
  });

  it('can match every ID on the list', () => {
    const unmatchable = [...reservedFeedIds].filter((id) => !isReservedFeedId(makeTestFeedId(id)));

    expect(unmatchable).to.deep.equal([]);
  });
});
