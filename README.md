# DMF Trading website

A small static website. No installation, subscriptions, or build commands required.

## Publish on GitHub

1. Create a public GitHub repository called `dmf-trading-website`.
2. Upload the contents of this folder directly into the repository, with `index.html` at the top level. Do not upload the ZIP itself.
3. Open **Settings → Pages**. Choose **Deploy from a branch**, then **main** and **/ (root)**. Save.
4. Set **Custom domain** to `dmftrading.co.uk` (the `CNAME` file says the same) and save before changing DNS.
5. At your domain provider, add the records below. Replace `YOUR-USERNAME` with your GitHub account name.

| Type | Name | Value |
| --- | --- | --- |
| CNAME | www | YOUR-USERNAME.github.io |
| A | @ | 185.199.108.153 |
| A | @ | 185.199.109.153 |
| A | @ | 185.199.110.153 |
| A | @ | 185.199.111.153 |

Replace conflicting website records for `www` and `@`; preserve email records such as MX and TXT. The CNAME value has no `https://` and no repository name.

6. Return to **Settings → Pages** and enable **Enforce HTTPS** when available. DNS and certificate setup can take up to 24 hours.

With both sets of records, `www.dmftrading.co.uk` redirects to `dmftrading.co.uk`, the site's one address (the
canonical tag, the sitemap and `robots.txt` use it too).

Instructions checked against [GitHub's custom-domain guide](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site), September 2026.

## Edit

Edit `index.html` to change the page text and `styles.css` to change its appearance. Commit your changes on GitHub to update the published site.

Open `index.html` locally to preview. This package does not change your domain settings or publish anything automatically.

## Let Me Know (`letmeknow/`)

A phone and iPad web app that shows SMU, TabGod and AnyPhone status on each paired PC and alerts when one needs you. It is
published with the rest of the site at `/letmeknow/`. `letmeknow/DESIGN.md` explains how it works and
`letmeknow/PROTOCOL.md` is what each PC must answer.

- Tests: `node --test letmeknow/tests/status.test.mjs letmeknow/tests/push.test.mjs letmeknow/tests/phone.test.mjs letmeknow/tests/quefix.test.mjs letmeknow/tests/nav.test.mjs letmeknow/tests/answer.test.mjs letmeknow/tests/anyphone.test.mjs letmeknow/tests/setup.test.mjs letmeknow/tests/screens.test.mjs letmeknow/tests/network.test.mjs`
  (the same as `node --test letmeknow/tests/*.test.mjs`).
- Try it locally: `python letmeknow/dev/mock_pc.py`, then open `http://localhost:8765/letmeknow/`, choose Add a PC,
  Type the address and code instead, and use an address and code the script prints. The fake PCs listen on 8791 to
  8803 (the last one never answers). `--legacy` makes them answer as protocol 1.1 PCs (no alert-key fields, no 1.3);
  `--own` counts every request as one from the owner's own device, so after one pairing the phone adds the other
  fake apps by itself (protocol 1.3; `GET /dev/own?on=1` turns it on while running);
  `--normal-priority` keeps the script at normal priority (for timings).
- What every control does: with the script running, `node letmeknow/dev/controls.mjs` (headless Edge, about 40
  minutes) lists every control on every screen and state (`dev/states.mjs`), presses each one and compares what
  happened (screen, messages, the calls the PCs got, confirm boxes, page errors) with
  `letmeknow/dev/controls.expected.json`. A control that stops doing what it did, a new control with no entry and an
  entry with no control all fail. After a change on purpose: `--update`, then read the diff of the table.
  `--only=<part of a state id>` runs some states, `--sizes=393,820,1440` more sizes, `--inventory` only lists.
  Run it on an idle PC: on a busy one, presses time out and `--update` records them as frozen (read the diff).
  When another app holds 127.0.0.1:8791 (Sign Me Up does), start the mock with `--host 127.0.0.2` and run the
  script with `LMK_HOSTIP=127.0.0.2`; the mock takes about 25 s to start answering.
- Photos of every state at 375, 393, 430, 820, 1180 and 1440 px, dark and light, with a list of what is wrong on each
  (sideways scroll, controls under 44 px, clipped text): `node letmeknow/dev/shots.mjs --out=<folder>`.
- Speed of the first drawing of the list (11 apps on 8 PCs, median and spread of N runs at normal and slowed CPU):
  `node letmeknow/dev/perf.mjs`, see its first lines for the second copy of the mock it needs.
- Older screenshot script: `node letmeknow/dev/screens.mjs <folder>` (headless Edge).
- Releasing a change: raise `VERSION` in both `letmeknow/sw.js` and `letmeknow/app.js`, so installed copies offer
  the update.
- After pushing that to `main`, run
  `powershell.exe -NoProfile -ExecutionPolicy Bypass -File $env:USERPROFILE\.claude\scripts\app-versions.ps1`. It
  rewrites `Desktop\Text\App versions.txt` from `VERSION` in `letmeknow/sw.js` on the pushed `main`. The
  "App versions" logon task also runs it each time you log in.
