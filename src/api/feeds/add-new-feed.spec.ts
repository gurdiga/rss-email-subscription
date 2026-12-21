import { expect } from 'chai';
import { loadEmailAddresses } from '../../app/email-sending/emails';
import { getAccountIdByEmail } from '../../domain/account-crypto';
import { storeAccount } from '../../domain/account-storage';
import { demoAccountEmail } from '../../domain/demo-account';
import { AddNewFeedRequestData, FeedStatus } from '../../domain/feed';
import { accountHasFeed, isFeedNotFound, loadFeed, storeFeed } from '../../domain/feed-storage';
import { isErr } from '../../shared/lang';
import { si } from '../../shared/string-utils';
import {
  makeTestAccount,
  makeTestAccountId,
  makeTestEmailAddress,
  makeTestFeed,
  makeTestFeedId,
  purgeTestStorageFromSnapshot,
} from '../../shared/test-utils';
import { initSession } from '../session';
import { hashingSalt, makeMockRegenerateSession, makeTestApp } from '../test-utils';
import { addNewFeed } from './add-new-feed';

const feedId = makeTestFeedId('demo-feed');
const victimReplyTo = 'victim@example.com';

describe(addNewFeed.name, () => {
  afterEach(purgeTestStorageFromSnapshot);

  it('does not auto-approve a feed created from a demo session', async () => {
    const { app, session, accountId } = await setUpDemoSession();

    const response = await addNewFeed(
      'req',
      makeAddNewFeedRequest(),
      {},
      session,
      app,
      makeMockRegenerateSession(session)
    );
    expect(response.kind).to.equal('Success', JSON.stringify(response));

    const feed = loadFeed(accountId, feedId, app.storage);

    if (isErr(feed) || isFeedNotFound(feed)) {
      throw new Error(si`Expected to load the stored feed: ${JSON.stringify(feed)}`);
    }

    expect(feed.status).to.equal(FeedStatus.AwaitingReview);
  });

  it('does not add the feed’s replyTo as a confirmed subscriber for a demo session', async () => {
    const { app, session, accountId } = await setUpDemoSession();

    const response = await addNewFeed(
      'req',
      makeAddNewFeedRequest(),
      {},
      session,
      app,
      makeMockRegenerateSession(session)
    );
    expect(response.kind).to.equal('Success', JSON.stringify(response));

    const storedEmails = loadEmailAddresses(accountId, feedId, app.storage);

    if (isErr(storedEmails)) {
      throw new Error(si`Expected to load stored emails: ${storedEmails.reason}`);
    }

    const subscriberAddresses = storedEmails.validEmails.map((e) => e.emailAddress.value);

    expect(subscriberAddresses).to.deep.equal([demoAccountEmail]);
    expect(subscriberAddresses).not.to.include(victimReplyTo);
  });

  it('refuses a reserved feed ID', async () => {
    const { app, session, accountId } = await setUpDemoSession();
    const request = { ...makeAddNewFeedRequest(), id: 'Hello' };

    const response = await addNewFeed('req', request, {}, session, app, makeMockRegenerateSession(session));

    expect(response).to.deep.include({ kind: 'InputError', message: 'Feed ID is taken', field: 'id' });
    expect(accountHasFeed(accountId, makeTestFeedId('Hello'), app.storage)).to.equal(false);
  });

  it('refuses an ID that differs only in case from another account’s', async () => {
    const { app, session } = await setUpDemoSession();
    const otherAccountId = makeTestAccountId('b'.repeat(64));
    const request = { ...makeAddNewFeedRequest(), id: 'News' };

    storeFeed(otherAccountId, makeTestFeed({ id: 'news' }), app.storage);

    const response = await addNewFeed('req', request, {}, session, app, makeMockRegenerateSession(session));

    expect(response).to.deep.include({ kind: 'InputError', message: 'Feed ID is taken', field: 'id' });
  });

  it('refuses a reserved feed name', async () => {
    const { app, session, accountId } = await setUpDemoSession();
    const request = { ...makeAddNewFeedRequest(), displayName: 'Feed-Subscription Support' };

    const response = await addNewFeed('req', request, {}, session, app, makeMockRegenerateSession(session));

    expect(response).to.deep.include({
      kind: 'InputError',
      message: 'This feed name is reserved',
      field: 'displayName',
    });
    expect(accountHasFeed(accountId, feedId, app.storage)).to.equal(false);
  });
});

function makeAddNewFeedRequest(): AddNewFeedRequestData {
  return {
    displayName: 'Demo Feed',
    url: 'https://example.com/rss.xml',
    id: feedId.value,
    replyTo: victimReplyTo,
    emailBodySpec: 'full-item-text',
    emailSubjectSpec: 'item-title',
    notifyOnSubscribe: 'false',
  };
}

async function setUpDemoSession() {
  const app = makeTestApp();
  const email = makeTestEmailAddress(demoAccountEmail);
  const accountId = getAccountIdByEmail(email, hashingSalt);

  storeAccount(app.storage, accountId, makeTestAccount({ email: demoAccountEmail, confirmationTimestamp: new Date() }));

  const session = { cookie: {} } as any;
  const initResult = initSession(app.storage, session, accountId, email);

  if (isErr(initResult)) {
    throw new Error('Expected initSession to succeed in test setup');
  }

  return { app, session, accountId };
}
