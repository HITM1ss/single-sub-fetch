# Single subscription fetch service

A small Node.js 22 service for one fixed Clash Meta subscription. The operator pins exactly one HTTPS URL by setting its SHA-256 digest as `SUB_SHA256`. Each request must present the exact URL. There is no general-purpose destination selection.

## Run

Run `npm test` with the offline fixtures and `npm run build` for a syntax check. Set `SUB_SHA256` to the 64 lowercase hexadecimal characters computed over the complete UTF-8 URL, without a trailing newline. Set `PORT` to the listening port and start with `npm start`. No external packages are required.

## HTTP interface

- `GET /healthz` checks the process without fetching anything.
- `GET /api?ua=clash.meta&url=<encoded-url>` returns the pinned subscription and its usage metadata. A client supporting a fetch proxy prefix can use `https://your-host.example/api?url=`.
- A mismatching URL is rejected locally. Redirects are never followed. The service accepts only GET and HEAD, limits the subscription to 8 MiB and times out after 14 seconds.

The original URL is a credential. Use HTTPS and a host you trust, disable query-string logging at every layer, and keep configuration and actual URLs out of source control. A holder of the URL can retrieve the subscription. Only operate this service where both the host and the subscription provider permit its use.
