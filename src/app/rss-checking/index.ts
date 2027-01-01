import { AppEnv } from '../../api/init-app';
import { AccountId } from '../../domain/account';
import { AppSettings } from '../../domain/app-settings';
import { Feed } from '../../domain/feed';
import { AppStorage } from '../../domain/storage';
import { isEmpty } from '../../shared/array-utils';
import { isErr } from '../../shared/lang';
import { LoggerFunction, makeCustomLoggers } from '../../shared/logging';
import { humanSize } from '../../shared/number-utils';
import { si } from '../../shared/string-utils';
import { EmailContent, escapeHtml, htmlBody } from '../email-sending/email-content';
import { sendEmail } from '../email-sending/email-delivery';
import { FullEmailAddress } from '../email-sending/emails';
import { markFeedCheckFailureAlerted, recordFeedCheckFailure, resetFeedCheckFailures } from './feed-check-failures';
import { selectNewItems } from './item-selection';
import { getLastPostMetadata, recordLastPostMetadata } from './last-post-timestamp';
import { recordNewRssItems } from './new-item-recording';
import { parseScheduledRssFeed } from './rss-feed-worker';
import { makeCappedFetch } from './fetch';
import { checkRobotsTxt } from './robots-txt';
import { fetchRss, scheduledFeedMaxBytes } from './rss-response';

const suppressAlertPatterns = [/getaddrinfo ENOTFOUND/, /Connect Timeout Error/];
const alertAfterConsecutiveFailures = 10;

export async function checkRss(
  accountId: AccountId,
  feed: Feed,
  storage: AppStorage,
  env: AppEnv,
  settings: AppSettings
): Promise<number | undefined> {
  const feedDisplayName = feed.displayName;
  const { logError, logInfo, logWarning } = makeCustomLoggers({
    module: 'rss-checking',
    feedId: feed.id.value,
    accountId: accountId.value,
    feedDisplayName,
  });
  const { url } = feed;
  const robotsTxtVerdict = await checkRobotsTxt(url);

  if (robotsTxtVerdict.kind === 'Disallowed') {
    logError('Disallowed by robots.txt', { url, rule: robotsTxtVerdict.rule });
    await recordFailureAndMaybeAlert(accountId, feed, storage, env, settings, false, logError);

    return 1;
  }

  if (robotsTxtVerdict.kind === 'Unreachable') {
    const { reason } = robotsTxtVerdict;

    logError('Failed fetching robots.txt', { url, reason });

    const isSuppressed = suppressAlertPatterns.some((x) => x.test(reason));

    await recordFailureAndMaybeAlert(accountId, feed, storage, env, settings, isSuppressed, logError);

    return 1;
  }

  const startTime = Date.now();
  const rssResponse = await fetchRss(url, makeCappedFetch(scheduledFeedMaxBytes));
  const durationMs = Date.now() - startTime;

  if (isErr(rssResponse)) {
    logError('Failed fetching RSS', { url, reason: rssResponse.reason, durationMs });

    const isSuppressed = suppressAlertPatterns.some((x) => x.test(rssResponse.reason));

    await recordFailureAndMaybeAlert(accountId, feed, storage, env, settings, isSuppressed, logError);

    return 1;
  }

  const rssParsingResult = await parseScheduledRssFeed(rssResponse);

  if (isErr(rssParsingResult)) {
    logError('Failed parsing RSS items', { reason: rssParsingResult.reason });

    await recordFailureAndMaybeAlert(accountId, feed, storage, env, settings, false, logError);

    return 1;
  }

  const resetResult = resetFeedCheckFailures(accountId, feed.id, storage);

  if (isErr(resetResult)) {
    logError('Failed resetting feed check failures', { reason: resetResult.reason });
  }

  const { validItems, invalidItemCount, firstInvalidItems } = rssParsingResult;

  if (invalidItemCount > 0) {
    logWarning('Found invalid items', {
      count: invalidItemCount,
      first2InvalidItems: firstInvalidItems, // Only 2 because of Docker’s 16k log message length.
    });
  }

  if (isEmpty(validItems)) {
    logError('No valid items', { url });
    return 1;
  }

  let lastPostMetadata = getLastPostMetadata(accountId, feed.id, storage);

  if (isErr(lastPostMetadata)) {
    logError('Failed reading last post metadata', { reason: lastPostMetadata.reason });
    return 1;
  }

  const newItems = selectNewItems(validItems, lastPostMetadata);

  if (newItems.length === 0) {
    logInfo('No new items', { feedId: feed.id.value });
    return;
  }

  const recordingResult = recordNewRssItems(accountId, feed.id, storage, newItems);

  if (isErr(recordingResult)) {
    logError('Failed recording new items', { reason: recordingResult.reason });
    return 1;
  }

  const report = {
    xmlSize: humanSize(new Blob([rssResponse.xml]).size),
    durationMs,
    validItems: validItems.length,
    lastPostMetadata,
    newItems: newItems.length,
    writtenItems: recordingResult,
  };

  logInfo('RSS check report', { report });

  const result = recordLastPostMetadata(accountId, feed.id, storage, newItems);

  if (isErr(result)) {
    logError('Failed recording last post metadata', { reason: result.reason });
    return 1;
  }

  if (result) {
    logInfo('Recorded last post metadata', { recordedLastPostMetadata: result });
  }

  return 0;
}

async function recordFailureAndMaybeAlert(
  accountId: AccountId,
  feed: Feed,
  storage: AppStorage,
  env: AppEnv,
  settings: AppSettings,
  isSuppressed: boolean,
  logError: LoggerFunction
): Promise<void> {
  const failureState = recordFeedCheckFailure(accountId, feed.id, storage);

  if (isErr(failureState)) {
    logError('Failed recording feed check failure', { reason: failureState.reason });
    return;
  }

  const shouldAlert = !isSuppressed && !failureState.alerted && failureState.count >= alertAfterConsecutiveFailures;

  if (!shouldAlert) {
    return;
  }

  const sendResult = await sendAlertEmail(feed, env, settings.fullEmailAddress);

  if (isErr(sendResult)) {
    logError('Failed sending alert email', { reason: sendResult.reason });
    return;
  }

  const markResult = markFeedCheckFailureAlerted(accountId, feed.id, storage);

  if (isErr(markResult)) {
    logError('Failed marking feed check alert as sent', { reason: markResult.reason });
  }
}

async function sendAlertEmail(feed: Feed, env: AppEnv, from: FullEmailAddress) {
  const to = feed.replyTo;
  const replyTo = to;

  return await sendEmail(from, to, replyTo, makeAlertEmailContent(feed), env);
}

export function makeAlertEmailContent(feed: Feed): EmailContent {
  return {
    subject: 'Alert: failed to check your feed',
    htmlBody: htmlBody(si`
      <p>Hello,</p>

      <p>
        We had trouble checking your <b>${escapeHtml(feed.displayName)}</b> feed
        and could not retrieve new items. We’ll keep trying automatically.
      </p>

      <p>Just for reference, this is the feed URL:</p>
      <pre>${escapeHtml(feed.url.toString())}</pre>

      <p>Have a nice day.</p>
    `),
  };
}
