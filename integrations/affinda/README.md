# <img src="logo.png" height="20"> Affinda

Extract structured data from documents using AI-powered parsing. Upload resumes, invoices, bank statements, passports, job descriptions, and other documents (PDF, DOCX, JPG, PNG, etc.) to receive clean structured JSON output. Classify documents automatically by type, validate extracted data with configurable rules, and redact sensitive information from resumes. Match resumes against job descriptions to rank candidates or jobs. Manage workspaces, collections, organizations, and document annotations.

## Events

Enable the **Document Created** trigger and select a workspace ID from **List Workspaces**. The connection's Affinda API key must be able to read that workspace in its configured region.

The trigger checks the [Affinda document list](https://docs.affinda.com/api-reference/documents/get-list-of-all-documents) every 15 minutes. It starts with new documents only and waits at least 15 minutes after creation before reporting them. Example output:

```json
{"region":"global","organizationIdentifier":"org123","workspaceIdentifier":"mEFayXdO","documentIdentifier":"abcdXYZ","createdAt":"2026-12-21T18:00:00Z","fileName":"invoice.pdf"}
```

Retries reuse the same event ID for the region, organization, workspace, document ID, and creation time. Documents deleted before they can be listed may be missed. This trigger does not report parsing or validation.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
