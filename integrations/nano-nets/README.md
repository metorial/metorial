# <img src="logo.png" height="20"> Nanonets

Extract structured data from unstructured documents using AI-powered OCR and deep learning. Create and manage document processing workflows to extract fields and tables from invoices, receipts, forms, purchase orders, bank statements, and other document types. Upload documents as files or URLs for synchronous or asynchronous processing, receiving extracted data with confidence scores and bounding boxes. Train custom image classification and object detection models with labeled data. Manage human-in-the-loop review processes including approving, rejecting, and moderating extracted predictions. Apply post-processing transformations such as date formatting, currency detection, regex matching, lookup enrichment, and custom Python scripts. Import documents from email, Dropbox, Google Drive, OneDrive, and SharePoint. Export processed data to Google Sheets, QuickBooks, Xero, Salesforce, databases (PostgreSQL, MySQL, MSSQL), and other platforms.

## Events

Enable **OCR Page Prediction Available** and select a trained OCR model using
the ID under **My Models**. The first check establishes a baseline; later checks
report a page ID and, when available, the parent file ID. See the [event example
and polling limits](docs/SPEC.md#events) and the [prediction-list API](https://docs.nanonets.com/reference/ocrmodellistpredictionfiles).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
