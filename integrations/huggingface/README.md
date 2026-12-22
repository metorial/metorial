# <img src="https://provider-logos.metorial-cdn.com/huggingface.png" height="20"> Huggingface

Manage machine learning model, dataset, and Spaces repositories on Hugging Face Hub. Create, update, delete, and configure Git-based repositories with version control, branching, tagging, and pull requests. Upload and download model files and datasets. Run model inference for tasks like text generation, image generation, summarization, embeddings, and classification via serverless or dedicated endpoints. Search and discover models, datasets, and Spaces by author, task, language, or tags. Create and manage Spaces for hosting ML-powered application demos. Participate in community discussions, open pull requests, and post comments on repositories. Organize related items into collections. Manage organizations and access control.

## Tools

### Get User Info

Get information about the authenticated user, including username, email, organizations, and account details.

### Search Models

Search for machine learning models on Hugging Face Hub by keyword, author, library, pipeline task, and tags.

### Search Datasets

Search for datasets on Hugging Face Hub by keyword, author, tags, and sort order.

### Search Spaces

Search for Spaces on Hugging Face Hub by keyword, author, tags, and sort order.

### Create Repository

Create a new model, dataset, or Space repository on Hugging Face Hub. Supports setting visibility, SDK type (for Spaces), and license.

### Delete Repository

Permanently delete a model, dataset, or Space repository.

### Duplicate Repository

Duplicate a Space, model, or dataset repository into a new repository.

### Get Repository Info

Get metadata for a model, dataset, or Space repository.

### Update Repository Visibility

Change a repository's public/private visibility.

### List Repository Refs

List the branches, tags, and optionally pull request refs of a repository.

### List Repository Files

List files and directories in a Hugging Face repository at a path and revision, recursively or page by page.

### Get File Content

Download any repository file, including large model weights and files in private or gated repositories, as a downloadable file with its MIME type, size, and resolved commit.

### Upload File

Upload or update a text file in a repository, committing directly or opening a pull request.

### Delete File

Delete a repository file, committing directly or opening a pull request.

### List Discussions

List discussions and pull requests on a Hugging Face repository, filtered by type, status, author, or search text.

### Get Discussion

Get details, comments, and events for a discussion or pull request.

### Create Discussion

Create a discussion or pull request on a repository.

### Comment on Discussion

Post a markdown comment on a discussion or pull request.

### Update Discussion Status

Open, close, or merge a discussion or pull request.

### List Collections

List Hugging Face collections by owner, query, item, sort, and cursor.

### Get Collection

Retrieve a collection by slug and list its items.

### Create Collection

Create a collection for models, datasets, and Spaces.

### Update Collection

Update collection metadata, visibility, and theme.

### Delete Collection

Delete a collection without deleting its contained items.

### Add Collection Item

Add a model, dataset, or Space to a collection.

### Remove Collection Item

Remove an item from a collection.

### Get Space Runtime

Get runtime information for a Space, including hardware, stage, SDK, and storage details.

### Control Space

Pause, restart, or change hardware for a Space.

### Manage Space Secrets

List, add, or delete encrypted Space secrets.

### Manage Space Variables

List, add, or delete public Space variables.

### Chat Completion

Run an OpenAI-compatible chat completion through Hugging Face Inference Providers.

### Text Generation

Generate text with a Hugging Face text-generation model.

### Feature Extraction

Generate embeddings for semantic search, RAG, clustering, and similarity workflows.

### Text to Image

Generate an image from a text prompt and return it as a downloadable image file.

### Run Inference

Run generic inference on a Hugging Face model with task-specific inputs and parameters. Media outputs such as generated audio or images are returned as downloadable files.

## Events

Connect using a User Access Token that can manage webhooks. Enable **Repository Content
Changed**, **Discussion Changed**, or **Discussion Comment Changed** to automatically watch the
connected user's personal namespace. OAuth connections are not supported for these events.
Organization and other users' namespaces are not watched.

The Hub's `Webhook-Id` is the event ID. Retries reuse it and are deduplicated per registered hook
for 24 hours. Deliveries may arrive out of order and are limited to 1,000 per hook per 24 hours
by default. See the [event reference](https://huggingface.co/docs/hub/webhooks).

Example output: `{"deliveryId":"delivery-123","repoId":"6366c000a2abcdf2fd69a080","repoName":"some-user/some-repo","repoType":"model","repoUrl":"https://huggingface.co/some-user/some-repo","scope":"repo.content","updatedRefs":[{"ref":"refs/heads/main","oldSha":null,"newSha":"575db8b7a51b6f85eb06eee540738584589f131c"}]}`.

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
