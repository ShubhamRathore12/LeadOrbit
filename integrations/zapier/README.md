# LeadOrbit for Zapier

Native Zapier app: 7 instant triggers, 4 actions and 1 search.

| Triggers (instant, REST hooks) | Actions | Searches |
|---|---|---|
| New Lead · Lead Stage Changed · Lead Assigned · New Activity · WhatsApp Message Received · Task Completed · Form Submitted | Create or Update Lead · Update Lead · Add Activity · Create Task | Find Lead (email/phone) |

## Publish

```bash
npm i -g zapier-platform-cli
cd integrations/zapier && npm install
zapier login
zapier register "LeadOrbit"   # first time only
zapier push
```

Then invite your team (or customers) with `zapier users:add` or submit the app for a public listing.

Your LeadOrbit API must be reachable over HTTPS (set `PUBLIC_URL`).

**Make (Integromat), n8n, Pabbly:** these don't need this app. Use their HTTP/Webhook modules with the endpoints under **Integrations → REST API** in LeadOrbit.
