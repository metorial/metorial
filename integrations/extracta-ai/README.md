# <img src="logo.svg" height="20"> Extracta.ai

Extract structured data from unstructured documents including PDFs, Word files, text files, and scanned images (PNG, JPG) using AI and OCR. Create and manage extraction templates with custom fields (string, object, array types) to define what data to extract. Upload files for batch processing with options for table extraction, visual/chart detection, handwritten text recognition, checkbox detection, long document handling, PDF page splitting, and specific page range processing. Classify documents into predefined categories with optional automatic extraction. Use pre-built templates for common document types like invoices, receipts, contracts, resumes, bank statements, business cards, and emails. Check remaining account credits for usage tracking. Supports up to 27 languages.

Enable the `extraction_batch_finished` callback and select an extraction template
on the API-key connection. Each event identifies the template and batch once
[Extracta reports the batch finished](https://docs.extracta.ai/data-extraction-api/api-endpoints-data-extraction/2.-view-extraction).
See the [specification](docs/SPEC.md#triggers) for the output and polling limits.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
