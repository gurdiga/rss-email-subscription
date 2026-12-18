# rss-email-subscription

RSS-to-email: checks each feed on its own [cron schedule][0] (hourly by default) and mails new items to its subscribers from `<feed-id>@feedsubscription.com`.

The API is in `src/api/server.ts`. Everything ships as the Docker composition in `docker-compose.yml`. More in [host/](host/README.md), [smtp-out](docker-services/smtp-out/README.md) and [postilion](docker-services/postilion/README.md).

[0]: https://github.com/node-cron/node-cron#cron-syntax

## Storage

Under `DATA_DIR_ROOT`:

```
/settings.json
/accounts/<account-id>/account.json
/accounts/<account-id>/feeds/<feed-id>/feed.json
/accounts/<account-id>/feeds/<feed-id>/emails.json
/accounts/<account-id>/feeds/<feed-id>/lastPostMetadata.json
/accounts/<account-id>/feeds/<feed-id>/inbox/<delivery-id>.json
/accounts/<account-id>/feeds/<feed-id>/outbox/<delivery-id>/<message-id>.json
/accounts/<account-id>/feeds/<feed-id>/deliveries/<delivery-id>/item.json
/accounts/<account-id>/feeds/<feed-id>/deliveries/<delivery-id>/timestamp.json
/accounts/<account-id>/feeds/<feed-id>/deliveries/<delivery-id>/<status>/<message-id>.json
/qid-index/<qid>
/confirmation-secrets/<secret>.json
/paddle-customers/<customer-id>.json
/sessions/
```

`<status>` is `postfixed`, `sent`, `deferred`, `bounced`, or the synthetic `mailbox-full`.
