import { SlateTool } from '@slates/provider';
import { z } from 'zod';
import { openAIServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const defaultImageModel = 'gpt-image-2.6-flare';
const retiredImageModels = new Set([
  'dall-e-2',
  'dall-e-3',
  'gpt-image-1',
  'gpt-image-1-mini',
  'gpt-image-1.5',
  'gpt-image-1.5-2025-12-16',
  'chatgpt-image-latest'
]);
const currentImageModels =
  /^gpt-image-2(?:\.(?:5|6)-(?:sunburst|flare))?(?:-\d{4}-\d{2}-\d{2})?$/;

export let generateImage = SlateTool.create(spec, {
  name: 'Generate Image',
  key: 'generate_image',
  description: `Generate downloadable PNG images from a text prompt with a GPT image model. Choose the size and quality, and describe the desired style in the prompt.`,
  tags: {
    readOnly: true,
    destructive: false
  }
})
  .input(
    z.object({
      prompt: z.string().describe('Text description of the image to generate'),
      model: z
        .string()
        .optional()
        .describe(`GPT image model ID. Omit to use ${defaultImageModel}.`),
      n: z
        .number()
        .int()
        .min(1)
        .max(10)
        .optional()
        .describe('Number of images to generate (1-10)'),
      quality: z
        .enum(['standard', 'hd', 'low', 'medium', 'high', 'auto'])
        .optional()
        .describe(
          'Use low, medium, high, or auto. The legacy standard and hd settings require a retired model.'
        ),
      size: z
        .string()
        .regex(
          /^(?:auto|[1-9]\d*x[1-9]\d*)$/,
          'Use auto or WIDTHxHEIGHT in positive whole pixels.'
        )
        .optional()
        .describe(
          'Use auto (the default) or pixel dimensions such as 1024x1024, 1536x1024, or 2048x2048. GPT Image 2 models require multiples of 16, up to 3840 pixels per edge, from 655360 to 8294400 total pixels, and an aspect ratio between 1:3 and 3:1.'
        ),
      style: z
        .enum(['vivid', 'natural'])
        .optional()
        .describe('Optional style instruction added to the image prompt.'),
      outputFormat: z
        .enum(['url', 'b64_json'])
        .optional()
        .describe(
          'Omit or use "b64_json" to receive downloadable images. Provider-hosted image URLs are unavailable.'
        ),
      user: z.string().optional().describe('Unique identifier for the end-user')
    })
  )
  .output(
    z.object({
      images: z
        .array(
          z.object({
            url: z.string().optional().describe('Temporary URL of the generated image'),
            attachmentIndex: z
              .number()
              .optional()
              .describe('Zero-based index of the downloadable image'),
            mimeType: z.string().optional().describe('MIME type of the downloadable image'),
            revisedPrompt: z
              .string()
              .optional()
              .describe('Revised prompt if provided by OpenAI')
          })
        )
        .describe('Generated images'),
      createdAt: z.number().describe('Unix timestamp when images were created'),
      attachmentCount: z.number().describe('Number of downloadable images')
    })
  )
  .handleInvocation(async ctx => {
    let { model = defaultImageModel, outputFormat, style, quality, prompt } = ctx.input;
    if (retiredImageModels.has(model)) {
      throw openAIServiceError(
        `OpenAI retired ${model}. Choose an available GPT image model or omit model to use ${defaultImageModel}.`
      );
    }
    if (currentImageModels.test(model) && ctx.input.size && ctx.input.size !== 'auto') {
      let [widthText, heightText] = ctx.input.size.split('x');
      let width = Number(widthText);
      let height = Number(heightText);
      let pixels = width * height;
      if (
        width % 16 !== 0 ||
        height % 16 !== 0 ||
        Math.max(width, height) > 3840 ||
        pixels < 655360 ||
        pixels > 8294400 ||
        Math.max(width, height) > 3 * Math.min(width, height)
      ) {
        throw openAIServiceError(
          `The requested size is unsupported by ${model}. Choose 1024x1024, 1536x1024, 1024x1536, or another size within the model's resolution limits.`
        );
      }
    }
    if (outputFormat === 'url') {
      throw openAIServiceError(
        'GPT image models return downloadable images. Omit outputFormat or use "b64_json".'
      );
    }
    if (quality === 'hd' || quality === 'standard') {
      throw openAIServiceError('Use low, medium, high, or auto for GPT image quality.');
    }

    let client = createClient(ctx);
    let result = await client.createImage({
      prompt: style ? `${prompt}\n\nImage style: ${style}.` : prompt,
      model,
      n: ctx.input.n,
      quality,
      size: ctx.input.size,
      user: ctx.input.user
    });

    if (!result.data?.length) {
      throw openAIServiceError('OpenAI returned no generated images.');
    }

    let images: {
      url?: string;
      attachmentIndex: number;
      mimeType: string;
      revisedPrompt?: string;
    }[] = [];
    for (let image of result.data) {
      if (!image.b64_json) {
        throw openAIServiceError('OpenAI returned a generated image without PNG content.');
      }
      await ctx.addAttachment({
        type: 'content',
        content: new Response(Buffer.from(image.b64_json, 'base64')),
        mimeType: 'image/png'
      });
      images.push({
        url: image.url,
        attachmentIndex: images.length,
        mimeType: 'image/png',
        revisedPrompt: image.revised_prompt
      });
    }

    return {
      output: {
        images,
        createdAt: result.created,
        attachmentCount: images.length
      },
      message: `Generated **${images.length}** image(s) from prompt.`
    };
  })
  .build();
