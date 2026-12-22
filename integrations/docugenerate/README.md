# DocuGenerate

Create reusable templates from public DOCX, DOC, ODT, RTF, TXT, or SQL files, then generate downloadable documents by merging templates with JSON data. Manage template settings, folders, and source files; download originals, PDF previews, PNG thumbnails, and generated documents. Generation supports PDF, Word, OpenDocument, text, HTML, PNG, and ZIP output, plus PDF attachments and merging. API processing regions include the United States, European Union, United Kingdom, and Australia.

Multiple data objects produce a combined file by default. Set `singleFile` to false for a ZIP archive and use `outputName` to customize each generated filename. Template version history requires an eligible provider plan. The API supports changing its setting, while version restoration and deletion remain web-app operations.

## Events

Enable `document_generated` using your existing regional API-key connection and select the template to watch. `document_generated` observes only documents stored by DocuGenerate; direct binary responses are not stored and do not trigger it. These events check the [DocuGenerate lists](https://api.docugenerate.com/) every 15 minutes. They are best effort over the last hour and report at most 100 records per source per poll. Use the document ID with `download_document` to retrieve a file.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
