import { diffString } from 'json-diff';
import { AccountId, isAccountId } from '../../domain/account';
import { EditFeedRequest, EditFeedResponse, Feed, containsReservedWords, makeEditFeedRequest } from '../../domain/feed';
import { isReservedFeedId } from '../../domain/feed-id';
import { applyEditFeedRequest, isFeedNotFound, loadFeed } from '../../domain/feed-storage';
import { makeAppError, makeInputError, makeNotAuthenticatedError, makeSuccess } from '../../shared/api-response';
import { isErr } from '../../shared/lang';
import { makeCustomLoggers } from '../../shared/logging';
import { si } from '../../shared/string-utils';
import { AppRequestHandler } from '../app-request-handler';
import { App } from '../init-app';
import { checkSession, isAuthenticatedSession } from '../session';
import { getFeedAccountId, reservedFeedNameMessage } from './add-new-feed';

export const editFeed: AppRequestHandler = async function editFeed(reqId, reqBody, _reqParams, reqSession, app) {
  const { logInfo, logWarning, logError } = makeCustomLoggers({ module: editFeed.name, reqId });
  const session = checkSession(reqSession);

  if (!isAuthenticatedSession(session)) {
    logWarning('Not authenticated', { reason: session.err.reason });
    return makeNotAuthenticatedError();
  }

  const { accountId } = session;
  const editFeedRequest = makeEditFeedRequest(reqBody);

  if (isErr(editFeedRequest)) {
    logError(si`Failed to ${makeEditFeedRequest.name}`, {
      field: editFeedRequest.field,
      reason: editFeedRequest.reason,
    });
    return makeInputError(editFeedRequest.reason, editFeedRequest.field);
  }

  const feedIdHasChanged = editFeedRequest.id.value != editFeedRequest.initialId.value;

  if (feedIdHasChanged && isReservedFeedId(editFeedRequest.id)) {
    logWarning('Refused a reserved feed ID', {
      id: editFeedRequest.id.value,
      initialId: editFeedRequest.initialId.value,
    });
    return makeInputError('Feed ID is taken', 'id');
  }

  if (feedNameIsNewlyReserved(editFeedRequest, accountId, app)) {
    logWarning('Refused a reserved feed name', { displayName: editFeedRequest.displayName });
    return makeInputError(reservedFeedNameMessage, 'displayName');
  }

  // The check ignores case, so without this, changing only the case of
  // an ID would collide with the feed being renamed.
  const renamedFeed = { accountId, feedId: editFeedRequest.initialId };
  const feedAccountId = getFeedAccountId(editFeedRequest.id, app.storage, reqId, renamedFeed);

  if (isErr(feedAccountId)) {
    logError(si`Failed to check if ${getFeedAccountId.name}`, { reason: feedAccountId.reason });
    return makeAppError();
  }

  if (feedIdHasChanged && isAccountId(feedAccountId)) {
    const errorMessage =
      feedAccountId.value === session.accountId.value // prettier: keep these stacked
        ? 'You already have a feed with this ID'
        : 'Feed ID is taken';

    logWarning(errorMessage, {
      id: editFeedRequest.id.value,
      initialId: editFeedRequest.initialId.value,
    });

    return makeInputError(errorMessage, 'id');
  }

  const result = applyEditFeedRequest(editFeedRequest, accountId, app.storage);

  if (isErr(result)) {
    logError(si`Failed to ${applyEditFeedRequest.name}`, { reason: result.reason });
    return makeAppError();
  }

  logInfo('Feed updated', {
    accountId: accountId.value,
    editFeedRequest,
    diff: diffFeed(...result),
  });

  const logData = {};
  const responseData: EditFeedResponse = {
    feedId: editFeedRequest.id.value,
  };

  return makeSuccess('Feed updated. 👍', logData, responseData);
};

// A feed that already has such a name keeps it. When the stored feed
// can’t be loaded, applyEditFeedRequest fails on it anyway.
function feedNameIsNewlyReserved(editFeedRequest: EditFeedRequest, accountId: AccountId, app: App): boolean {
  if (!containsReservedWords(editFeedRequest.displayName)) {
    return false;
  }

  const storedFeed = loadFeed(accountId, editFeedRequest.initialId, app.storage);

  return !isErr(storedFeed) && !isFeedNotFound(storedFeed) && storedFeed.displayName !== editFeedRequest.displayName;
}

export function diffFeed(f1: Feed, f2: Feed) {
  const f1d = diffable(f1);
  const f2d = diffable(f2);

  return diffString(f1d, f2d, { color: false });
}

function diffable(x: any) {
  return JSON.parse(JSON.stringify(x));
}
