# <img src="logo.png" height="20"> Aryn

Parse, segment, and extract structured data from 30+ document types including PDFs and Office files. Convert complex documents into structured JSON, Markdown, or HTML with labeled bounding boxes for titles, tables, images, and text. Extract tables with cell-level content, run OCR in multiple languages, and summarize images. Store parsed documents in DocSets, extract metadata properties as key-value pairs using GenAI, and search across documents and metadata with vector and keyword search. Analyze document collections using natural language queries in deep analytics workspaces. Add documents from URLs, download stored original files, and execute inspected query plans. Supports chunking strategies and property-based filtering.

## Events

Watch new DocSets with `docset_created`, or select a DocSet to receive
`document_added`. For best-effort observation of all terminal
[asynchronous tasks](https://docs.aryn.ai/docparse/tutorials/async_requests_tutorial)
visible to your key, use `partition_task_finished` or `add_document_task_finished`. Aryn can omit
tasks that stop between polls.
Events are checked every 15 minutes using the connected API key.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
