# Registering KatNotes with Microsoft and Google

Signing in to OneDrive or Google Drive goes through an app registration. The
ones built into KatNotes are in `src/storage/clientIds.ts`, and people who use
the app need none of this. These steps are for:

- **the maintainer**, once per service, to fill in `clientIds.ts`;
- **anyone who prefers their own registration**: enter its ID in the app under
  ⚙ → the service → **Advanced**.

A service whose ID is empty in `clientIds.ts` can't be signed in to, except
through Advanced.

The browser hands the sign-in back through a page on the phone itself
(`127.0.0.1`, see `modules/loopback`), so both registrations are of the
desktop kind.

## OneDrive

In the [Microsoft Entra admin center](https://entra.microsoft.com), under
*App registrations → New registration*:

1. Name: KatNotes.
2. Supported accounts: any organization **and personal Microsoft accounts**.
3. Redirect URI: *Public client/native (mobile & desktop)*, `http://localhost`.
4. Copy the *Application (client) ID*. There is no secret.

Microsoft's guide lists an Azure account with a subscription and a tenant as
prerequisites. Work and school accounts may be stopped by their administrator
from using an app whose publisher isn't verified.

## Google Drive

In the [Google Cloud console](https://console.cloud.google.com):

1. Create a project and enable the **Google Drive API** in it.
2. Set up the OAuth consent screen for external users and publish it (*In
   production*). While it is in *Testing*, sign-ins stop working after 7 days.
3. Create an OAuth client of type **Desktop app**, not Android. Copy its
   client ID and client secret.

The secret may go into `clientIds.ts`: Google doesn't expect desktop clients to
keep it confidential, and PKCE protects the sign-in.

### Google's review

KatNotes asks for the full `drive` scope, because `drive.file` hides the files
that the computer's Drive app uploads. Google calls that scope restricted.
Until it has reviewed the app, users see an "unverified app" warning and only
100 people in total can sign in. The review needs a home page, a privacy
policy, a demo video and the reason for the scope above. Google also describes
a yearly security assessment for apps that can reach the data through a
server; KatNotes has no server.
