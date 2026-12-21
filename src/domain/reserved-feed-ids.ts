// Feed IDs become sender addresses, so these would let a customer’s
// feed write as the service. Not checked in makeFeedId, because that
// also runs on stored feeds, and at least one has such an ID already.
//
// Lowercase and without separators, the way isReservedFeedId compares.
export const reservedFeedIds = new Set([
  // Ours
  'hello',
  'system',
  'sample',
  'demo',
  'root',
  'catchall',
  'feedsubscription',
  'vlad',

  // Could pass for us
  'support',
  'customersupport',
  'customerservice',
  'help',
  'billing',
  'payments',
  'account',
  'accounts',
  'accountsecurity',
  'passwordreset',
  'admin',
  'administrator',
  'security',
  'info',
  'contact',
  'team',
  'noreply',
  'donotreply',
  'unsubscribe',

  // Mail roles
  'postmaster',
  'abuse',
  'hostmaster',
  'webmaster',
  'listmaster',
  'mailerdaemon',
  'bounce',
  'bounces',
]);
