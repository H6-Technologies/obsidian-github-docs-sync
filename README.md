# GitHub Docs Sync (Obsidian plugin)

Connect a folder in your Obsidian vault to a documents folder (like `docs/`) in a GitHub repository.
Write in Obsidian, and your notes are saved to GitHub. Edits made on GitHub come back into Obsidian.

Works on desktop and mobile. You do **not** need Git installed.

## Install (about 5 minutes)

1. **Copy the plugin into your vault.** In your vault, open the hidden folder `.obsidian/plugins/`
   and create a folder called `github-docs-sync`. Put these 2 files inside it:
   `main.js` and `manifest.json`.
   (On a Mac, press `Cmd+Shift+.` in Finder to show hidden folders.)
2. **Turn it on.** In Obsidian: Settings → Community plugins → turn off Restricted mode if asked →
   click the refresh icon → enable **GitHub Docs Sync**.
3. **Create a GitHub token** (it works like a password for this one plugin):
   - GitHub → your profile picture → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Repository access: **Only select repositories** → pick your repo.
   - Permissions → Repository permissions → **Contents: Read and write**.
   - Generate it, then copy the token (starts with `github_pat_`).
4. **Fill in the plugin settings** (Settings → GitHub Docs Sync): token, owner (your username), repository name,
   branch (`main`), the GitHub folder (e.g. `docs`) and a vault folder (e.g. `GitHub Docs`).
5. Click **Test**, then click the **GitHub icon** in the left ribbon to sync.

## How to use it

| What you want | How |
|---|---|
| Two-way sync | GitHub icon in the left ribbon, or Command palette → "Sync now" |
| Only get GitHub's changes | Command palette → "Download changes from GitHub" |
| Only send your changes | Command palette → "Upload changes to GitHub" |
| Automatic | Settings → "Sync every … minutes", and/or "Sync when Obsidian starts" |

Each upload is **one commit** on GitHub, so your history stays clean and readable.

## Safety rules (what the plugin will and won't do)

- **It never deletes files**, on either side. If you delete a note in Obsidian it comes back on the next sync;
  delete it on GitHub too (or instead) to remove it for good. This trades a small annoyance for zero risk of losing work.
- **Conflicts never lose work.** If the same file changed in Obsidian *and* on GitHub, your Obsidian version is kept
  and GitHub's version is saved next to it as `name (GitHub conflict).md`. Copy what you need from it, delete the copy,
  and the next sync uploads your version.
- **It never overwrites someone else's push.** If GitHub changes during an upload, the upload is cancelled and you just sync again.
- Hidden files (like `.gitkeep`) are skipped.

## Things to know

- Your token is saved in `.obsidian/plugins/github-docs-sync/data.json`. Don't share or publish that file.
  If you think it leaked, delete the token on GitHub and make a new one.
- Very large repositories (tens of thousands of files) are not supported. Point the plugin at a folder in a normal-sized repo.
- A brand-new, completely empty repository needs at least one file (add a README on GitHub) before the first sync.

## For developers

```bash
npm install
npm run build   # type-checks, then writes main.js
npm run dev     # rebuilds on every save
```

Code layout: `src/github.ts` talks to the GitHub API, `src/sync.ts` decides what to download, upload or flag as a conflict,
`src/main.ts` is the settings screen, buttons and commands.
