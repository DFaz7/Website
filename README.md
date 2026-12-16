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
published with the rest of the site at `/letmeknow/`.

This folder is a published copy. The app's source, tests, dev tools and notes (`DESIGN.md`, `PROTOCOL.md`) are in
the `Let Me Know` project folder beside this repo (`Let Me Know\letmeknow`): edit there, then run
`Let Me Know\publish.ps1`, which copies the app here and commits and pushes this repo. Never edit this folder by hand.
