# To do

Cloud sync is built on the `cloud-sync` branch. It needs two IDs from you,
then a test on the phone, before 1.2.0 can go out.

## 1. Get the IDs (you)

You do this once; users don't have to. More detail is in docs/registering.md.

**Microsoft** ([Entra admin center](https://entra.microsoft.com) → *App registrations → New registration*)

- [ ] Name: KatNotes
- [ ] Supported accounts: any organization **and personal Microsoft accounts**
- [ ] Redirect URI: *Public client/native (mobile & desktop)*, `http://localhost`
- [ ] Give Claude the *Application (client) ID*

**Google** ([Cloud console](https://console.cloud.google.com))

- [ ] Create a project and enable the **Google Drive API**
- [ ] Set up the consent screen for external users and publish it: **In production**, not *Testing*
- [ ] Create an OAuth client of type **Desktop app** (not Android)
- [ ] Give Claude the client ID. The secret too, or put it into `src/storage/clientIds.ts` yourself

The two are independent: with only one ID, do steps 2 and 3 for that service.

## 2. Add the IDs and build (Claude)

- [ ] Fill in `src/storage/clientIds.ts`
- [ ] Run `npm test`, `npm run typecheck` and `npx expo lint`
- [ ] Build an APK: `npx eas-cli@latest build -p android --profile preview`

## 3. Test on the phone (you)

Use a **copy** of your notes, in a folder that your computer's OneDrive or
Google Drive app syncs. For each service:

- [ ] Sign in: ⚙ → the service → Sign in. Did the browser return by itself?
- [ ] Choose the folder; all notes arrive
- [ ] Edit a note on the phone; it shows up on the computer
- [ ] Edit a note on the computer; sync the phone
- [ ] Edit the same note on both before syncing; both versions are kept, under Sync
- [ ] Add a photo, delete a note, restart the app; still signed in

Then once:

- [ ] Switch GitHub → OneDrive → Google Drive; no notes are lost
- [ ] Google: does sign-in work without the client secret?
- [ ] Share a note as Markdown and as a PDF with pictures

## 4. Release 1.2.0

- [ ] Fix what the phone test found
- [ ] Open a PR from `cloud-sync` to `master` and merge it
- [ ] Check that `app.json` still says 1.2.0 / version code 5, and that `changelogs/5.txt` is right
- [ ] Tag the release commit `v1.2.0`

## 5. Google's review

Until Google reviews the app, users see an "unverified app" warning and only
100 people can sign in.

- [ ] Home page and privacy policy
- [ ] Demo video
- [ ] Written reason for the full `drive` scope
- [ ] Submit it in the Cloud console

## Later

From "Not yet" in the README:

- [ ] Rename a page and rewrite the links to it, like the desktop
- [ ] Sync with a local folder (Syncthing, FolderSync)
- [ ] Custom callouts from the desktop's config
- [ ] Give `{kt:new}` tasks their id on the phone
