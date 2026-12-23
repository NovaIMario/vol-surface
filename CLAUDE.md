# Vol Surface Lab: notes for Claude

Implied-volatility surfaces for Bitcoin and Ether options, from Deribit's public data. Live: https://novaimario.github.io/vol-surface/

## Commands
| Do | Command |
|---|---|
| test | `npm test` |
| fetch new data | `npm run snapshot` |
| run it locally | `python -m http.server 8000` |

## Where to start reading
- `README.md`, "How it works" and "Layout".

## Going live
Push to `main`: GitHub Actions runs the tests, then publishes the site to GitHub Pages. Every morning it also fetches a new snapshot and commits it.

## Watch out
- Plain ES modules with no build step and no dependencies. They don't load from `file://`: use a local server, and
  reload without the cache (Ctrl+Shift+R) after an edit.
- **A bot commits to `main` every day: `git pull` before you start and before you push.**
- Numbers in the README belong to a dated snapshot: say which.
- Keep the numbers in `README.md` true: measure again when you change what they describe.
- Never commit keys, passwords or `.env` files.
