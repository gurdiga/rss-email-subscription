// Feed IDs become sender addresses, so these would let a customer’s
// feed write as the service. Not checked in makeFeedId, because that
// also runs on stored feeds, and at least one has such an ID already.
export const reservedFeedIds = new Set([
  // Ours
  'hello',
  'system',
  'sample',
  'demo',
  'root',
  'catch-all',
  'feedsubscription',

  // Could pass for us
  'support',
  'help',
  'billing',
  'payments',
  'account',
  'accounts',
  'admin',
  'security',
  'info',
  'contact',
  'team',
  'noreply',
  'no-reply',

  // Mail roles
  'postmaster',
  'abuse',
  'hostmaster',
  'webmaster',
  'mailer-daemon',
]);
