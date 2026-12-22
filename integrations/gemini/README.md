# <img src="logo.svg" height="20"> Gemini

Use Google's Gemini Developer API to generate text, process multimodal prompts, create images and Veo videos, generate embeddings, count tokens, upload and manage files, inspect model metadata, and manage explicit context caches.

Supported workflows include:

- Text generation with system instructions, safety settings, structured JSON output, thinking controls, code execution, Google Search grounding, and URL Context.
- Multimodal prompts with inline data or uploaded File API references.
- Image generation through native Gemini image models and Imagen models.
- Asynchronous Veo video generation with operation polling and downloadable MP4 output.
- Text embeddings with single and batch inputs.
- File API upload, list, get, and delete operations.
- Cached content create, list, get, update, and delete operations.
- Model list/get metadata and token counting.

## Events

Enable **Batch Finished** or **Video Generated** with a Gemini Developer API key
that can manage webhooks. The integration creates a webhook in the key's project
and sends job IDs, statuses, and available output references or errors.
See the [event format](docs/SPEC.md#triggers) and [Gemini's webhook guide](https://aistudio.google.com/docs/webhooks).

## License

This integration is licensed under the [FSL-1.1](https://github.com/metorial/metorial-platform/blob/dev/LICENSE).

<div align="center">
  <sub>Built with ❤️ by <a href="https://metorial.com">Metorial</a></sub>
</div>
