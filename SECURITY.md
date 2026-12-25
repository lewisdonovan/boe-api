# Security

Please report vulnerabilities privately through GitHub: Security tab, then "Report a vulnerability".
Do not open a public issue for security problems.

The package makes read-only requests to public APIs. The only secret it handles is your AEMET API key. It sends the key in a request header to `opendata.aemet.es` and never writes it to a URL, a log or the cache.
