# KatNotes mobile

An Android companion to [katnotes](https://github.com/devinthemtn/katnotes) (the Go CLI/TUI/GUI). It reads
and writes the same Markdown notes, the same way, and syncs through a
OneDrive or Google Drive folder, or the GitHub repo that `katnotes sync` pushes to.

- **Pages and journal:** `pages/<slug>.md` and `journal/YYYY-MM-DD.md`, with a
  **Today** button that creates the entry from the journal template.
- **Search, tags and pins:** search over titles, tags and text; tag filter
  chips; pinned notes listed first.
- **Editor:** raw Markdown with a toolbar (heading, bold, italic, task, link,
  image, date, `{due:}`), continuation of lists and tasks on Enter, and a
  `[[` picker that writes real `[Title](../pages/id.md)` links.
- **Preview:** rendered with the desktop's own code (copied into
  `src/katnotes/`):
  - task checkboxes you can tap, which stamp `done:<date>`;
  - `{due:… pri:…}` chips;
  - `> [!NOTE]` callouts;
  - `{{highlights}}`;
  - `@tags`;
  - note links, which show missing notes dimmed;
  - images from `assets/`.
- **Images:** add from the photo library or the camera into `assets/`. Names
  are slugified like the desktop's, and identical files are reused.
- **Share:** the share button in a note sends it to another app, as the Markdown file or as a
  PDF with its pictures.
- **Offline first:** the phone keeps a full copy and syncs when it can.

## Run it

You need Node 22.18+ (24 recommended) and **Expo Go for SDK 58** on the phone.

```sh
npm install
npm start          # scan the QR code with Expo Go
```

### Build an APK

`eas.json` has two profiles:

- `preview` builds an installable **APK**;
- `production` builds an AAB for the Play Store.

The version and version code live in `app.json`. Raise **both** for every
release, and describe the change in
`fastlane/metadata/android/en-US/changelogs/<versionCode>.txt`. Tag the
release commit `v<version>`.

```sh
npx eas-cli@latest login                               # once; needs a free expo.dev account
npx eas-cli@latest build -p android --profile preview
```

The first build asks to link the project, which adds
`extra.eas.projectId` to `app.json`, and to generate an Android keystore
(let EAS manage it). The build runs on Expo's servers. When it finishes,
download the APK from the link it prints and install it on the phone; you
may need to allow installing from unknown sources.

## Connect your notes repo

1. Create a **fine-grained personal access token** at
   GitHub → Settings → Developer settings → Fine-grained tokens:
   - Repository access: *Only select repositories* → your notes repo
   - Permissions: *Contents* → **Read and write**
2. In the app, open ⚙ and enter the repo as `owner/name`, the branch (`main`)
   and the token, then Save. The app checks that the token can push.

The token is kept in the Android Keystore through `expo-secure-store`.

On the desktop, keep using `katnotes sync` (`git pull --rebase` + push). The
phone's commits are named `katnotes-mobile sync <date time>`.

## Sync with OneDrive or Google Drive

On the computer:

1. Install the OneDrive or Google Drive app, if it isn't there yet.
2. Move your notes folder into the folder it syncs, and point `notes_dir` in
   the desktop's `config.toml` at the new place.

On the phone:

1. Open ⚙ → **OneDrive** or **Google Drive** → **Sign in**.
2. Open the notes folder (the one with `pages` and `journal` in it) and tap
   **Use**. If you are new to KatNotes, tap **Create a KatNotes folder**.

Good to know:

- Don't keep a `.git` folder inside a synced folder: the sync app can damage
  it. Use either `katnotes sync` with GitHub or a cloud drive, not both.
- Google hasn't reviewed KatNotes yet, so it may warn that the app is
  unverified, and only 100 people can sign in until it has.
- KatNotes asks for access to all your Drive files, because the narrower
  permission hides files the computer uploads. It lists folders so you can
  choose one, and then reads and writes only `pages`, `journal` and `assets`
  in the folder you chose.
- In Expo Go the browser ends on a page that can't be reached. Copy its
  address into the app to finish signing in.

The sign-in is kept in the Android Keystore through `expo-secure-store`. The
app registrations behind it are described in
[docs/registering.md](docs/registering.md).

## How sync works

`src/storage/sync.ts` does a three-way comparison per file. It compares:

- the file's content hash at the last sync (git's, SHA-1 for Google Drive,
  QuickXorHash for OneDrive);
- whether the phone changed the file since then;
- the remote hash now.

Only `pages/*.md`, `journal/<date>.md` and `assets/*` are synced. Every other
file in the repo or folder is left alone.

| phone | remote | result |
|---|---|---|
| unchanged | changed | download (or delete) |
| changed | unchanged | upload (on GitHub, as **one commit**) |
| changed | changed, same content | nothing |
| changed | changed | **conflict**: the remote version takes the file's place; the phone's version is saved as `pages/<id>-conflict-<time>.md` and listed under **Sync**, with *Use mine*, *Use theirs* and *Keep both* |
| deleted | changed | the remote version comes back |

If someone pushes while the phone is committing, the ref update fails as "not
a fast-forward" and the sync runs again. On the cloud drives files go up one
by one, and each is checked first: OneDrive refuses to replace a file that
changed since it was listed. Google Drive has no such check, so the app looks
at the file again right before writing. An edit that lands in that moment is
overwritten; Drive keeps it as an older version of the file.

When you switch to another service, folder or repo, nothing is deleted. Files
that are the same on both sides settle, files that differ become conflicts, and
the rest is copied across. If the remote suddenly has no notes at all, sync
stops instead of emptying the phone.

Sync runs at these times:

- on start;
- when the app returns to the foreground;
- when it goes to the background with unsynced edits;
- 20 s after an edit;
- on pull-to-refresh.

## Format compatibility

`src/core/note.ts` and `src/core/yamlv3.ts` port the desktop's frontmatter
handling, including yaml.v3's quoting rules. Saving a note on the phone gives
exactly the bytes katnotes would write:

- the same key order;
- the same quoting;
- the original UTC offsets kept for `created`;
- `contains_task` and `kattasks` kept up to date.

`test/golden/main.go` runs the **real katnotes Go code** over
`test/fixtures/in` and writes `test/fixtures/out`. The tests then require the
TypeScript output to match it byte for byte.

```sh
npm test            # node --test, no Jest needed
npm run typecheck
npx expo lint
npm run golden      # regenerate fixtures from ../katnotes (needs Go)
```

## F-Droid builds

F-Droid only accepts apps built from source, so:

- `package.json` sets `expo.autolinking.android.buildFromSource`, which
  compiles the Expo modules instead of linking their prebuilt AARs;
- `plugins/withFdroid.js` keeps Google's encrypted dependency list out of the
  APK;
- the store text and pictures are in `fastlane/metadata/android/`.

## Layout

```
src/app/            screens (expo-router): list, note/[kind]/[id], settings, sync
src/core/           pure TS ports of katnotes' notes package, plus byte helpers
src/katnotes/       files copied unchanged from katnotes-gui/frontend/src (see its README)
src/render/         Markdown → HTML preview page (CSP-locked WebView)
src/storage/        Vault (local mirror + index), sync engine, expo FS,
                    GitHub, OneDrive and Google Drive backends, sign-in
modules/loopback/   Kotlin: catches the redirect at the end of a sign-in
src/ui/             context, editor operations, preview component, theme
test/               golden, sync, GitHub and cloud API, sign-in, render and editor tests
```

## Not yet

- **Other backends:** a local folder through Storage Access Framework (for
  Syncthing, FolderSync and the like). It would be a new `Backend` in
  `src/storage/`.
- **Renaming pages.** The desktop rewrites links in other notes when a page
  is renamed; this app doesn't do that yet.
- **Custom callouts.** Types from the desktop's `config.toml` aren't read,
  because the config isn't in the notes repo. The five GitHub callout types
  work.
- **katTasks linking.** `{kt:new}` tasks get their id the next time the
  desktop saves the note.

## Licence

MIT, see [LICENSE](LICENSE). Parts come from the Expo app template, see
[THIRD_PARTY.md](THIRD_PARTY.md).
