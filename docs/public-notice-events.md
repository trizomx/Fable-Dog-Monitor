# Public notification history

The dashboard counter shows unread public notifications. Opening the list does not mark anything read. Signed-in users and visitors use the same feed when they have access to the dashboard; private nodes, hidden notices, and disabled site visibility are still respected. Administrators can mark notices read or unread, hide them, pin them, or delete them in **Notifications → Public notices**. Reading only affects the unread count. Pinned notices come first; within each group, newer notices come first.

Offline, traffic and resource rules create a notice when triggered and a separate recovery notice when the evaluator confirms recovery. A missing sample does not end an episode. Old notifications do not expire automatically. Existing active episodes retain their IDs, timestamps and moderation state; episodes that were already withdrawn in older versions cannot be reconstructed.

Enable **Notifications → Alert rules → + → Bill reminder** and set the days before the node's expiry date (0 disables future reminders). A reminder is posted once per node and expiry date, including for auto-renewing nodes. It uses the existing expiration timezone, and is checked by the hourly schedule and when the rule is saved. This is a public dashboard reminder based on the configured expiry date, not an invoice from a provider or an email/webhook delivery. Billing details respect the site's price visibility setting.

Deploy the Worker and install the matching theme to use the history UI. Old themes can continue reading the legacy feed; original event records are stored in a separate D1 table. Deleted event IDs are kept as tombstones to prevent the next evaluator or bill check from posting them again.
