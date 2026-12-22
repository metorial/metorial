# <img src="logo.jpeg" height="20"> Browserless

Automate headless Chrome/Chromium browsers in the cloud for web scraping, content extraction, and browser automation tasks. Scrape pages with CSS selectors, Smart Scrape cascading strategies, URL mapping, asynchronous crawls, rendered HTML retrieval, web search, Lighthouse audits, and custom Puppeteer functions. Generate PDFs, screenshots, URL exports, and browser-triggered downloads with file bytes returned through Slate attachments. Unblock protected pages with optional content, cookies, screenshot attachments, and Browserless WebSocket handoff metadata. BrowserQL and BaaS session management remain separate long-lived browser control surfaces and are not exposed as REST tools in this integration.

## Events

Enable **Crawl Finished** on a connection with a Browserless Cloud token and the desired region. It checks every 15 minutes for completed, failed, or cancelled crawls after the first check. Example: `{"crawlId":"crawl_123","status":"completed","totalPages":15,"completedPages":15,"createdAt":"2026-12-21T18:00:00Z","completedAt":"2026-12-21T18:05:00Z"}`. The crawl ID is also the stable event ID. Expired crawls cannot be recovered, and accounts with many crawls may take multiple checks to catch up. See the [Crawl API](https://docs.browserless.io/rest-apis/crawl) and [event behavior](docs/SPEC.md#events).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
