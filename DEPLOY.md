# Deploying and developing

How to run your own copy of Incremental Routing on a web host, with this repository's own
GitHub Pages setup as the example, and how to work on it on your own machine.
[README.md](README.md) describes what the app does and how it works.

## Host it anywhere

The app is a static site: the page, its scripts and the timetable, which the browser downloads
once and searches itself. Walk and bike routes come from a routing server that the browser asks
directly, so nothing runs on the host. Any host that serves files can serve it.

**Build it.** With your 511.org token in `builder/.env` (see
[Develop locally](#develop-locally)):

```sh
cd builder && uv run ir-build-data          # the timetable, into frontend/public/data
cd ../frontend && npm ci && npm run build   # the site, into frontend/dist
```

Then upload everything in `frontend/dist`: `index.html`, `assets/`, `data/` (`manifest.json`
and the timetable, `timetable-<hash>.sqlite.gz`), the app's manifest and icons
(`manifest.webmanifest`, `icon.svg`, `icon-*.png`) and `_headers`. The largest file is the
timetable, at about 9 MB.

**What the host has to get right:**

- **HTTPS.** Browsers only offer to install the site as an app over HTTPS. All the hosts
  below serve it.
- **Caching.** `data/manifest.json` names the current timetable, so browsers must check it on
  every visit (`Cache-Control: no-cache`). The timetable and the files in `assets/` have a hash
  in their names and can be kept for good (`Cache-Control: public, max-age=31536000,
  immutable`); the rest, such as `index.html` and the icons, are checked. `_headers` sets this
  for hosts that read it, such as Cloudflare and Netlify. Elsewhere, set the same headers in
  the host's own settings. A host that can't set headers, such as GitHub Pages, works too.
  Browsers then keep the manifest for as long as the host's default (10 minutes on GitHub
  Pages), so a new timetable can take that long to reach them. They also check the timetable
  for changes now and then, which is a quick request, not a new download.
- **Compression.** The timetable is already gzipped, so serve it as it is. A host that also
  sends it with `Content-Encoding: gzip` works too: the app looks at the data it receives, not
  the headers.
- **The address.** The site can be at the root of a domain or subdomain, such as
  `trips.example.com`, or under a path, such as `example.github.io/incremental_routing/`. For
  a path, build it for that path: `npm run build -- --base /incremental_routing/`. The Deploy
  workflow does this by itself on GitHub Pages.
- **A weekly rebuild.** Agencies change their schedules, and 511.org's feed follows, so build
  and upload the site again every week. The Deploy workflow
  ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)) does this for GitHub Pages.
  For another host, replace its Pages steps (the last three of its build job, and its publish
  job) with `npm run build` and the host's own upload step.

**Some hosts:**

- **GitHub Pages:** the example below, and what this repository uses.
  - free for public repositories; a private one needs a paid plan;
  - it can't set headers;
  - it serves the site from a path (`<user>.github.io/<repository>/`) unless you give it your
    own domain.
- **Cloudflare:** free, and it reads `_headers`.
- **Netlify:** reads `_headers`.
- **Vercel:** the headers go in its own `vercel.json`.

### Walk and bike routing

The browser asks the routing server for each walk or bike leg, sending only its two ends.
Which server it asks is set when the site is built, from these environment variables (or a
`frontend/.env` file, never committed):

- `VITE_ROUTING_PROVIDER` is `valhalla` (the default) or `straight-line`. Valhalla's bike times
  already allow for hills, and its bike routes come with heights for the height profile.
  `straight-line` needs no routing service: each walk and bike leg is a straight line, timed
  from its length, and the page's footer says *Routing: straight-line*.
- `VITE_VALHALLA_ROUTE_URL` is the public FOSSGIS server by default,
  `https://valhalla1.openstreetmap.de/route`. Another Valhalla server works too, such as one
  you run yourself, if it needs no key and takes requests from pages on other sites (CORS).

For example, `VITE_ROUTING_PROVIDER=straight-line npm run build`.

The FOSSGIS server is free under a fair-use policy: fine for a few friends planning trips, not
for heavy use. Since each person's browser asks it, it sees their IP address and the ends of
each walk or bike leg, and it counts each person's requests separately. A routing service that
needs a key can't be used yet: anyone can read what's built into the page, so it would have to
be each person's own key, and the app has no way to take one.

## Example: GitHub Pages (free)

This is how this repository is published. A GitHub Actions workflow builds the timetable from
511.org's feed and publishes the site on GitHub Pages whenever `main` changes, and again every
Monday morning, so the schedules stay current. Pages can serve it on a subdomain of your own
domain, with HTTPS.

Anyone with the address can use it: there are no logins. Each person's plans stay in their own
browser (they can save them as JSON files to keep or share), and the site stores none of them.
Walk and bike routes come from the public FOSSGIS Valhalla server, free under a fair-use policy
([Walk and bike routing](#walk-and-bike-routing), above).

You need:

- this repository on GitHub (yours, or a fork), public, with Actions enabled;
- a free 511.org API token: <https://511.org/open-data/token>;
- for your own address, a domain whose DNS you can change (this example uses Cloudflare's).

One-time setup:

1. **The 511.org token.** On GitHub, in the repository's *Settings → Secrets and variables →
   Actions*, add a *New repository secret* named `API_511_KEY`, with your token.
2. **Turn on Pages.** In *Settings → Pages*, under *Build and deployment*, set *Source* to
   *GitHub Actions*.
3. **Your subdomain** (optional; without one, the site is at
   `https://<user>.github.io/<repository>/`).
   - In Cloudflare's dashboard, open your domain's *DNS → Records* and add a record: type
     *CNAME*, name `trips` (for `trips.example.com`), target `<user>.github.io`, with *Proxy
     status* set to *DNS only*. GitHub can then issue the site's certificate.
   - In the repository's *Settings → Pages*, enter `trips.example.com` under *Custom domain*
     and save. Once the DNS check passes, tick *Enforce HTTPS*; the certificate can take a
     few minutes to an hour.
   - Recommended: verify the domain in your own GitHub settings (*Settings → Pages → Add a
     domain*), so that no other account can use it for a site.
4. **The first deploy.** In the repository's *Actions* tab, choose *Deploy*, then *Run
   workflow* on `main`. It runs the tests, downloads the feed and builds the timetable (a
   couple of minutes), and publishes the site. Its address is in the *Publish* job's summary.

The site is built for its address, so if you add or change the custom domain after a deploy,
run *Deploy* once more.

After that:

- Every push to `main` deploys, and every Monday a run rebuilds the timetable from that week's
  feed. A run that fails (511.org is down, say) publishes nothing, so the site keeps the
  timetable it has, and GitHub emails you. The next Monday's run tries again, or *Run
  workflow* does now.
- GitHub turns off a public repository's scheduled workflows after 60 days without a commit.
  To keep the Monday runs going, a run that finds no commit in the last 50 days adds an empty
  one ("Keep the weekly timetable update scheduled"). While you're committing, it does nothing.
- To change the routing settings, add them as repository variables, named as above
  (`VITE_ROUTING_PROVIDER`, `VITE_VALHALLA_ROUTE_URL`): *Settings → Secrets and variables →
  Actions → Variables*. The next deploy builds with them.
- The site is about 10 MB, well within GitHub Pages' limits (a 1 GB site, and 100 GB of
  traffic a month).

## Develop locally

You need Python 3.11+ with [uv](https://docs.astral.sh/uv/), Node 22.12+, and your 511.org
token in `builder/.env`: copy [.env.example](.env.example) there and fill in `API_511_KEY`.

```sh
# Build the timetable: downloads the 511 feed, then writes frontend/public/data
cd builder
uv run ir-build-data

# Run the app
cd ../frontend
npm install
npm run dev                 # http://localhost:5173
```

- `npm run dev` asks the same routing server as the site.
  `VITE_ROUTING_PROVIDER=straight-line npm run dev` needs none (see
  [Walk and bike routing](#walk-and-bike-routing)).
- `npm run preview` builds the site and serves the build, as a host would, at
  <http://localhost:4173>.

### The transit data

- It's 511.org's regional feed: one GTFS feed for every Bay Area operator. That's 41 agencies,
  including Caltrain, BART, VTA, Muni, AC Transit, SamTrans, Golden Gate Transit and the
  ferries.
- The download is about 60 MB. `ir-build-data` loads it into a full SQLite database (about
  620 MB, in `builder/data/build`) and derives the timetable the browser downloads from it:
  28 MB, 8.6 MB gzipped, in `frontend/public/data`, which is never committed. It all takes
  about a minute. The key is never printed, even when a download fails.
- Agencies update their schedules at different times, so the build lists any agency whose
  schedule ends within 30 days. The app also names any agency whose schedule doesn't cover
  the day you're planning.
- `uv run ir-build-data --skip-download` builds from the feed already on disk.

### Tests

```sh
cd builder && uv run pytest && uv run ruff check .
cd frontend && npm test && npm run build
```

The builder tests run against a small synthetic GTFS feed (`builder/tests/conftest.py`). It
covers trips past midnight, holiday exceptions, stops without scheduled times, parent
stations, the daylight-saving change day, shapes and transfer rules. The frontend's timetable
tests read the same feed, built as the real timetable is, and compare the answers with ones
recorded from the app's former server. The CI workflow runs all of these on every push and
pull request.
