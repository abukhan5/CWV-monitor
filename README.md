# Core Web Vitals monitor

Track Core Web Vitals for many domains and URLs from one container. It runs
[sitespeed.io](https://www.sitespeed.io/) 44.10.0 with its Chrome UX Report (CrUX)
plugin, and adds a web page where you manage URLs, edit the config and read results.

Results are field data: the 75th percentile from real Chrome users over 28 days.
sitespeed.io's browser tests (video, waterfall, Speed Index) are switched off, because
they need about 8 GB of memory and 4 CPUs.

## Deploy

Build method: `Dockerfile`. Port: `3000`.

| Variable | Needed | What it is |
|---|---|---|
| `CRUX_API_KEY` | Yes | Your Google key with the Chrome UX Report API enabled |
| `ADMIN_PASSWORD` | Yes | At least 10 characters. Sign-in stays closed without it |
| `MAX_PAGES` | No | Page limit, 2000 by default |
| `DATA_DIR` | No | Where data is stored, `/app/data` by default |

Keep `/app/data` on persistent storage. It holds the URL list, config, history and reports.
Never commit real values for the two secrets.

## Use

1. **Domains and URLs**: paste a list or load a .txt or .csv file. A bare domain adds its home page.
2. **Config**: devices, what to collect, daily check time and extra sitespeed.io options as JSON.
3. **Check now**: runs straight away. Otherwise it runs daily at the time you chose.
4. **Dashboard**: choose a domain or page, phone or desktop, and a time range. It shows the latest
   figures, a graph per metric with Google's good and poor limits, and a comparison of domains or pages.
5. **Results**: filter every page in one table, or download a CSV.

The first check of a page also loads up to 40 earlier weeks from the CrUX History API, so graphs have
data from day one. It is topped up weekly.

Requests are spaced to stay under Google's limit of 150 a minute, so allow about a second
per page with two devices, and about two seconds the first time.

"No data" means Google has too few Chrome visitors for that page or domain.

## Run on your own machine

    docker build -t cwv-monitor .
    docker run -p 3000:3000 -e CRUX_API_KEY=... -e ADMIN_PASSWORD=... -v cwv-data:/app/data cwv-monitor

`npm test` runs an end-to-end test with made-up CrUX answers. It does not call Google.
