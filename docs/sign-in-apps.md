# Sign-in apps

A founder connects the company's mailbox (and later Instagram) by signing in at the provider. The provider only lets
an app ask for that access, so someone has to register an app there once. tpng can bring its own apps along
(`sign_in_apps` in `config/instance.json`), so a founder only clicks "With Google" or "With Microsoft"; an installation
can also store its own app in Connections, which then comes first. This page is for whoever makes tpng's apps.

```json
"sign_in_apps": {
  "google": { "client_id": "….apps.googleusercontent.com", "client_secret": "GOCSPX-…" },
  "microsoft": { "client_id": "00000000-0000-0000-0000-000000000000" }
}
```

The way back is `<HQ origin>/connect/callback`, for example `http://127.0.0.1:8910/connect/callback`.

## Microsoft (Outlook, Hotmail, Microsoft 365)

1. In the Microsoft Entra admin center (entra.microsoft.com), App registrations, New registration.
2. Supported account types: accounts in any organizational directory and personal Microsoft accounts.
3. Platform "Mobile and desktop applications", redirect URI `http://localhost/connect/callback` and
   `http://127.0.0.1/connect/callback` (Microsoft ignores the port of a loopback address). Allow public client flows.
4. API permissions, Microsoft Graph delegated: `offline_access`, `openid`, `email`, `IMAP.AccessAsUser.All`,
   `SMTP.Send`.
5. The application (client) ID goes into `sign_in_apps.microsoft.client_id`. There is no secret: the app proves itself
   with PKCE.

What to know:
- Personal accounts can sign in at once. A work tenant may only let its people consent to apps of a verified
  publisher; publisher verification needs a Microsoft partner ID of the company that owns the app.
- SMTP AUTH must be on for the mailbox; some tenants switch it off, then sending fails until their admin allows it.

## Google (Gmail, Google Workspace)

1. In the Google Cloud console, a project for tpng; Google Auth Platform, Branding (app name, support address,
   tpng's homepage and privacy policy), Audience External.
2. Data access: the scopes `openid`, `email` and `https://mail.google.com/`.
3. Clients, Create client, type Desktop app. The client ID and secret go into `sign_in_apps.google`; for a desktop
   app the secret is not secret and may ship with tpng. A desktop client returns only to loopback addresses, which is
   what a local HQ has.

What to know:
- While the app is in testing, only up to 100 listed test users can sign in, and their sign-in ends after 7 days.
- `https://mail.google.com/` is a restricted scope: publishing the app needs Google's verification and a yearly
  security assessment by an assessor Google names (it costs money). Until then tpng's Google app is for testers, and
  everyone else stores their own app in Connections (the steps are shown there).

## An HQ on the internet

The apps above return to loopback addresses, which works for a local HQ. An HQ under its own https address (hosted
tpng) needs a "Web application" client at Google, whose secret is confidential and must not ship in every
installation. For that, and for Instagram below, tpng needs one small service of its own at a fixed https address:

- `https://<tpng's domain>/connect/callback` is the one redirect registered at every provider.
- HQ starts the sign-in with `state` naming its own origin, signed so the service sends nobody elsewhere.
- The service trades the code for tokens with the confidential secret and hands them to that HQ once, over a
  short-lived one-time code HQ redeems; it also renews tokens that need the secret (Google's web clients).
- It keeps no tokens itself.

## Instagram (planned)

Instagram is connected through Postiz today. Connecting it directly needs:

- A Meta app of type Business with the product "Instagram API with Instagram Login" and the permissions
  `instagram_business_basic` and `instagram_business_content_publish`; comments and insights need
  `instagram_business_manage_comments` and `instagram_business_manage_insights`.
- The service above: Meta accepts only https redirects, and the code is traded with the app secret. Long-lived tokens
  last 60 days and are renewed with the token alone.
- An image address Meta can fetch: Meta takes posts by URL, so the image of an approved post has to be reachable on
  the internet for the moment of posting (for example a short-lived link from the same service).
- The account must be a business or creator account.
- Until Meta's App Review grants advanced access (it needs a verified business), only Instagram accounts added as
  testers of the app can connect.
