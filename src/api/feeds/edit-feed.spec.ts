import structuredClone from '@ungap/structured-clone';
import { expect } from 'chai';
import { AccountId } from '../../domain/account';
import { getAccountIdByEmail } from '../../domain/account-crypto';
import { storeAccount } from '../../domain/account-storage';
import { EditFeedRequestData, Feed, FeedStatus, makeFullItemText, makeItemTitle } from '../../domain/feed';
import { isFeedNotFound, loadFeed, storeFeed } from '../../domain/feed-storage';
import { isErr } from '../../shared/lang';
import {
  makeTestAccount,
  makeTestAccountId,
  makeTestEmailAddress,
  makeTestFeed,
  makeTestFeedHashingSalt,
  makeTestFeedId,
  makeTestUnixCronPattern,
  purgeTestStorageFromSnapshot,
} from '../../shared/test-utils';
import { App } from '../init-app';
import { initSession } from '../session';
import { hashingSalt, makeMockRegenerateSession, makeTestApp } from '../test-utils';
import { diffFeed, editFeed } from './edit-feed';

describe(editFeed.name, () => {
  afterEach(purgeTestStorageFromSnapshot);

  it('refuses renaming to a reserved ID', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'my-feed' }), app.storage);

    const response = await edit(app, session, { initialId: 'my-feed', id: 'hello' });

    expect(response).to.deep.include({ kind: 'InputError', message: 'Feed ID is taken', field: 'id' });
    expect(loadDisplayName(app, accountId, 'my-feed')).to.equal('Test Feed Name');
  });

  it('still edits a feed that already has a reserved ID', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'hello' }), app.storage);

    const response = await edit(app, session, { initialId: 'hello', id: 'hello' });

    expect(response.kind).to.equal('Success', JSON.stringify(response));
    expect(loadDisplayName(app, accountId, 'hello')).to.equal('New Name');
  });

  it('refuses renaming to another account’s ID in a different case', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'my-feed' }), app.storage);
    storeFeed(otherAccountId, makeTestFeed({ id: 'news' }), app.storage);

    const response = await edit(app, session, { initialId: 'my-feed', id: 'News' });

    expect(response).to.deep.include({ kind: 'InputError', message: 'Feed ID is taken', field: 'id' });
  });

  it('still edits a feed whose ID already differs only in case from another account’s', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'News' }), app.storage);
    storeFeed(otherAccountId, makeTestFeed({ id: 'news' }), app.storage);

    const response = await edit(app, session, { initialId: 'News', id: 'News' });

    expect(response.kind).to.equal('Success', JSON.stringify(response));
    expect(loadDisplayName(app, accountId, 'News')).to.equal('New Name');
  });

  it('refuses renaming a feed to a reserved name', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'my-feed' }), app.storage);

    const response = await edit(app, session, { initialId: 'my-feed', id: 'my-feed', displayName: 'FeedSubscription' });

    expect(response).to.deep.include({
      kind: 'InputError',
      message: 'This feed name is reserved',
      field: 'displayName',
    });
    expect(loadDisplayName(app, accountId, 'my-feed')).to.equal('Test Feed Name');
  });

  it('refuses a reserved name even when the feed already has it', async () => {
    const { app, session, accountId } = setUpSession();
    storeFeed(accountId, makeTestFeed({ id: 'my-feed', displayName: 'FeedSubscription' }), app.storage);

    const response = await edit(app, session, { initialId: 'my-feed', id: 'my-feed', displayName: 'FeedSubscription' });

    expect(response).to.deep.include({ kind: 'InputError', field: 'displayName' });
    expect(loadDisplayName(app, accountId, 'my-feed')).to.equal('FeedSubscription');
  });

  const otherAccountId = makeTestAccountId('b'.repeat(64));

  function setUpSession() {
    const app = makeTestApp();
    const email = makeTestEmailAddress('owner@test.com');
    const accountId = getAccountIdByEmail(email, hashingSalt);
    const session = { cookie: {} } as any;

    storeAccount(app.storage, accountId, makeTestAccount({ email: email.value, confirmationTimestamp: new Date() }));
    initSession(app.storage, session, accountId, email);

    return { app, session, accountId };
  }

  function edit(
    app: App,
    session: any,
    fields: Pick<EditFeedRequestData, 'id' | 'initialId'> & Partial<EditFeedRequestData>
  ) {
    const request: EditFeedRequestData = {
      displayName: 'New Name',
      url: 'https://test.com/rss.xml',
      replyTo: 'feed-replyTo@test.com',
      emailBodySpec: 'full-item-text',
      emailSubjectSpec: 'item-title',
      notifyOnSubscribe: 'false',
      ...fields,
    };

    return editFeed('req', request, {}, session, app, makeMockRegenerateSession(session));
  }

  function loadDisplayName(app: App, accountId: AccountId, feedId: string) {
    const feed = loadFeed(accountId, makeTestFeedId(feedId), app.storage);

    return isErr(feed) || isFeedNotFound(feed) ? feed : feed.displayName;
  }
});

describe('diffFeed', () => {
  it('properly displays diff, including URL change', () => {
    const feed: Feed = {
      kind: 'Feed',
      id: makeTestFeedId('valid-feedId'),
      displayName: 'Test Feed Display Name',
      url: new URL('https://test-url.com'),
      hashingSalt: makeTestFeedHashingSalt(),
      replyTo: makeTestEmailAddress('feed-replyTo@test.com'),
      cronPattern: makeTestUnixCronPattern(),
      status: FeedStatus.AwaitingReview,
      emailBodySpec: makeFullItemText(),
      emailSubjectSpec: makeItemTitle(),
      notifyOnSubscribe: false,
    };

    const updatedFeed = structuredClone(feed, { json: true });

    updatedFeed.displayName = 'New Feed Display Name';
    updatedFeed.url = new URL('https://test-url.com/rss.xml');

    expect(diffFeed(feed, updatedFeed)).to.equal(
      ` {
-  displayName: "Test Feed Display Name"
+  displayName: "New Feed Display Name"
-  url: "https://test-url.com/"
+  url: "https://test-url.com/rss.xml"
 }
`
    );
  });
});
