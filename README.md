# Crusade Companion

A Windows app for the Crusade guild on WoW Forever. It feeds the Crusade Guild Hub addon with:

- guild and recipe data from Blizzard's Armory
- raid reports and loot from Warcraft Logs, looked up a few minutes after each boss kill

It also shows WoW Forever blue posts in the app itself (**Latest Blue Post!**), with a "New Blue Post!" popup when
one arrives. Blue posts stay in the app; it doesn't write them into the addon. Versions before 0.2.4 did, so the app
takes those posts and their pictures back out of the addon's Data folder once.

## Install

1. Download `Crusade-Companion-Setup-<version>.exe` from the [latest release](https://github.com/NickThompsonDev/crusade-companion/releases/latest).
2. Run it. It installs for your Windows account only (no admin rights needed) and opens the app.
   The installer isn't code-signed, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**.
3. In **Settings**, choose your WoW Forever folder and enter your own free Battle.net and Warcraft Logs API keys.
   The app shows the steps. The keys stay on your PC, encrypted for your Windows account.

## Updates

The app checks this repo's releases every few hours and downloads a new version in the background. It installs
the next time you restart the app or quit it from the tray. **Settings → Updates** has a **Check now** button.

## Working on it

```
npm install
npm start          run from the source folder (it doesn't update itself)
npm test
npm run dist       build the installer into dist\ without publishing
```

To release: raise `version` in package.json, commit and push, then run `npm run release`. It builds the
installer and publishes it as a GitHub release through the GitHub CLI (`gh auth login` first), with the last commit's
message as the notes. Installed copies pick it up on their next check.
