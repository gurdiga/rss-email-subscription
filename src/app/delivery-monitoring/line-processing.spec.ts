import { expect } from 'chai';
import { PostfixDeliveryStatus, SyntheticDeliveryStatus } from '../../domain/delivery-status';
import { AppStorage } from '../../domain/storage';
import { makeErr } from '../../shared/lang';
import {
  makeSpy,
  makeStub,
  makeTestAccountId,
  makeTestFeedId,
  makeTestStorage,
  makeTestStorageFromSnapshot,
  purgeTestStorageFromSnapshot,
} from '../../shared/test-utils';
import {
  StoredMessageDetails,
  getDeliveryStatusFolderStorageKey,
  getQIdIndexEntryStorageKey,
  getStoredMessageStorageKey,
  loadStoredEmailMessage,
  recordQIdIndexEntry,
} from '../email-sending/item-delivery';
import {
  DeliveryAttemptDetails,
  expiredStatus,
  extractLines,
  getAdjustedStatus,
  getMessageIdFromStorageKey,
  handleLine,
  isDeliveryAttemptLine,
  makeDeliveryAttemptDetails,
  makeExpiryDetails,
  maybePurgeEmptyItemFolder,
} from './line-processing';

describe(extractLines.name, () => {
  it('returns the whole lines that end with \\n, and the rest', () => {
    expect(extractLines('')).to.deep.equal({ wholeLines: [], rest: '' });
    expect(extractLines('\n')).to.deep.equal({ wholeLines: [''], rest: '' });
    expect(extractLines('\nyes')).to.deep.equal({ wholeLines: [''], rest: 'yes' });
    expect(extractLines('one')).to.deep.equal({ wholeLines: [], rest: 'one' });
    expect(extractLines('one\ntwo\n')).to.deep.equal({ wholeLines: ['one', 'two'], rest: '' });
    expect(extractLines('one\ntwo\nthree')).to.deep.equal({ wholeLines: ['one', 'two'], rest: 'three' });
  });
});

const timestampString = '2026-02-21T14:34:44+00:00';
const validDeliveryLine =
  '2026-02-21T14:34:44+00:00 feedsubscription smtp-out[994]: Feb 21 14:34:44 feedsubscription postfix/smtp[107]: 889E418C048: to=<blah@gmail.com>, relay=gmail-smtp-in.l.google.com[74.125.133.27]:25, delay=0.69, delays=0.11/0.01/0.14/0.43, dsn=2.0.0, status=sent (250 2.0.0 OK  1682229731 h1-20020adff4c1000000b00304779faa61si272393wrp.152 - gsmtp)';

describe(isDeliveryAttemptLine.name, () => {
  it('tells if a string is a delivery line', () => {
    expect(isDeliveryAttemptLine(validDeliveryLine)).to.be.true;
    expect(isDeliveryAttemptLine('blah')).to.be.false;
  });
});

describe(makeDeliveryAttemptDetails.name, () => {
  it('returns the delivery details of a line when matches', () => {
    const result = makeDeliveryAttemptDetails(validDeliveryLine);
    const expectedResult: DeliveryAttemptDetails = {
      timestamp: new Date(timestampString),
      status: PostfixDeliveryStatus.Sent,
      qid: '889E418C048',
      message: '250 2.0.0 OK  1682229731 h1-20020adff4c1000000b00304779faa61si272393wrp.152 - gsmtp',
    };

    expect(result).to.deep.equal(expectedResult);
  });

  it('reports invalid status', () => {
    const result = makeDeliveryAttemptDetails(validDeliveryLine.replace('status=sent', 'status=parked'));

    expect(result).to.deep.equal(makeErr('Invalid status: "parked"'));
  });

  it('reports unmatching line', () => {
    const result = makeDeliveryAttemptDetails('blah');

    expect(result).to.deep.equal(makeErr('Line does not match'));
  });
});

const expiryLine =
  '2026-12-29T07:20:11+00:00 feedsubscription smtp-out[1006]: Dec 29 07:20:11 feedsubscription postfix/qmgr[108]: 1A7F1FC81D: from=<bounced-1798095753088-blah=gmail.com@feedsubscription.com>, status=expired, returned to sender';

describe(makeExpiryDetails.name, () => {
  it('returns the details of an expiry line', () => {
    const expectedResult: DeliveryAttemptDetails = {
      timestamp: new Date('2026-12-29T07:20:11+00:00'),
      status: expiredStatus,
      qid: '1A7F1FC81D',
      message: 'status=expired, returned to sender',
    };

    expect(makeExpiryDetails(expiryLine)).to.deep.equal(expectedResult);
  });

  it('recognizes forced expiry', () => {
    const result = makeExpiryDetails(expiryLine.replace('status=expired', 'status=force-expired'));

    expect(result?.status).to.equal(expiredStatus);
  });

  it('ignores other lines', () => {
    const queueActiveLine = expiryLine.replace(
      'status=expired, returned to sender',
      'size=4066, nrcpt=1 (queue active)'
    );

    expect(makeExpiryDetails(queueActiveLine)).to.be.undefined;
    expect(makeExpiryDetails(validDeliveryLine)).to.be.undefined;
  });
});

describe(handleLine.name, () => {
  afterEach(purgeTestStorageFromSnapshot);

  it('shelves an expired deferred message as bounced and drops its index entry', () => {
    testExpiry(PostfixDeliveryStatus.Deferred, PostfixDeliveryStatus.Bounced);
  });

  it('keeps an expired mailbox-full message as such and drops its index entry', () => {
    testExpiry(SyntheticDeliveryStatus.MailboxFull, SyntheticDeliveryStatus.MailboxFull);
  });

  it('ignores the expiry of a message that is not in the index', () => {
    expect(handleLine(expiryLine, makeTestStorageFromSnapshot({}))).to.be.undefined;
  });

  function testExpiry(oldStatus: StoredMessageDetails['status'], newStatus: StoredMessageDetails['status']) {
    const qid = '1A7F1FC81D';
    const details: StoredMessageDetails = {
      accountId: makeTestAccountId(),
      feedId: makeTestFeedId(),
      itemId: 'test-item-id',
      messageId: 'test-message-id',
      status: oldStatus,
    };
    const storage = makeTestStorageFromSnapshot({
      [getStoredMessageStorageKey(details)]: {
        to: 'blah@gmail.com',
        subject: 'Test subject',
        htmlBody: 'Test body',
        logRecords: [],
      },
    });

    recordQIdIndexEntry(
      storage,
      qid,
      details.accountId,
      details.feedId,
      details.itemId,
      details.messageId,
      details.status
    );

    expect(handleLine(expiryLine, storage)).to.be.undefined;
    expect(storage.hasItem(getQIdIndexEntryStorageKey(qid))).to.be.false;

    const message = loadStoredEmailMessage(storage, getStoredMessageStorageKey(details, newStatus), details.messageId);

    expect(message).to.deep.include({
      logRecords: [
        {
          status: newStatus,
          timestamp: new Date('2026-12-29T07:20:11+00:00'),
          logMessage: 'status=expired, returned to sender',
        },
      ],
    });

    if (newStatus !== oldStatus) {
      expect(storage.hasItem(getStoredMessageStorageKey(details, oldStatus))).to.be.false;
    }
  }
});

describe(getMessageIdFromStorageKey.name, () => {
  it('returns the basename of the storage key without the extension', () => {
    const result = getMessageIdFromStorageKey('/some/path/message-id.json');

    expect(result).to.equal('message-id');
  });

  it('returns an Err when the storage key unexpected', () => {
    const result = getMessageIdFromStorageKey('/some/path/.json');

    expect(result).to.deep.equal(makeErr('Invalid message storage key: "/some/path/.json"'));
  });
});

describe(maybePurgeEmptyItemFolder.name, () => {
  it('removes the item status folder if empty', () => {
    const removeItem = makeSpy<AppStorage['removeItem']>();
    const storage = makeTestStorage({ listItems: () => [], removeItem });

    const storedMessageDetails: StoredMessageDetails = {
      accountId: makeTestAccountId(),
      feedId: makeTestFeedId(),
      itemId: 'test-item-id',
      messageId: 'test-message-id',
      status: PostfixDeliveryStatus.Deferred,
    };
    const status = PostfixDeliveryStatus.Sent;

    const result = maybePurgeEmptyItemFolder(storage, storedMessageDetails, status);

    expect(result).to.be.undefined;
    expect(removeItem.calls).to.deep.equal([[getDeliveryStatusFolderStorageKey(storedMessageDetails, status)]]);
  });

  it('does NOT remove the item status folder when there are messages left', () => {
    const removeItem = makeSpy<AppStorage['removeItem']>();
    const storage = makeTestStorage({ listItems: () => ['test-message-id-1', 'test-message-id-2'], removeItem });

    const storedMessageDetails: StoredMessageDetails = {
      accountId: makeTestAccountId(),
      feedId: makeTestFeedId(),
      itemId: 'test-item-id',
      messageId: 'test-message-id',
      status: PostfixDeliveryStatus.Deferred,
    };
    const status = PostfixDeliveryStatus.Sent;

    const result = maybePurgeEmptyItemFolder(storage, storedMessageDetails, status);

    expect(result).to.be.undefined;
    expect(removeItem.calls).to.be.empty;
  });

  it('returns the Err from storage if any', () => {
    const err = makeErr('Storage boom!!');
    const removeItem = makeSpy<AppStorage['removeItem']>();
    const listItems = makeStub<AppStorage['listItems']>(() => err);
    const storage = makeTestStorage({ listItems, removeItem });

    const storedMessageDetails: StoredMessageDetails = {
      accountId: makeTestAccountId(),
      feedId: makeTestFeedId(),
      itemId: 'test-item-id',
      messageId: 'test-message-id',
      status: PostfixDeliveryStatus.Deferred,
    };
    const status = PostfixDeliveryStatus.Sent;

    const result = maybePurgeEmptyItemFolder(storage, storedMessageDetails, status);

    expect(result).to.deep.equal(makeErr('Failed to list remained messages: Storage boom!!'));
    expect(removeItem.calls).to.be.empty;
  });
});

describe(getAdjustedStatus.name, () => {
  const { Deferred } = PostfixDeliveryStatus;

  it('returns a synthetic status when the case', () => {
    const mailboxFullMessages = [
      'host alt1.gmail-smtp-in.l.google.com[142.250.153.26] said: 452-4.2.2 The email account that you tried to reach is over quota. Please direct 452-4.2.2 the recipient to 452 4.2.2  https://support.google.com/mail/?p=OverQuotaTemp h7-20020aa7c607000000b0050be1d05c73si7675270edq.40 - gsmtp (in reply to RCPT TO command)',
      "host alt1.gmail-smtp-in.l.google.com[142.250.147.26] said: 452-4.2.2 The recipient's inbox is out of storage space. Please direct the 452-4.2.2 recipient to 452 4.2.2  https://support.google.com/mail/?p=OverQuotaTemp a640c23a62f3a-c5a31db69bbsi1005541466b.131 - gsmtp (in reply to RCPT TO command)",
    ];

    for (const message of mailboxFullMessages) {
      expect(getAdjustedStatus(Deferred, message, Deferred)).to.equal(SyntheticDeliveryStatus.MailboxFull);
    }

    const timeOutMessage = 'connect to hotmail.com[204.79.197.212]:25: Operation timed out';

    expect(getAdjustedStatus(Deferred, timeOutMessage, Deferred)).to.equal(Deferred);
  });
});
