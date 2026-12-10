/**
 * Anthropic downloads the images a chat gives it as links (our product photos). When a site turns
 * its downloader away (robots.txt), the whole step fails with `media_download_failed` and the
 * paths of those images ("messages.6.content.0.content.6"), and every later step of the chat would
 * fail the same way, because the links stay in its history. This swaps each image the error names
 * for a short note, so the step can be sent again.
 */
import type { AiMessage } from './types';

export const IMAGE_LEFT_OUT = '(This image could not be downloaded, so it was left out. Do not choose it unseen.)';

type Block = { type?: unknown; content?: unknown };

/** Replaces the images named in a media_download_failed error; returns how many were replaced. */
export function dropUndownloadableImages(messages: AiMessage[], error: string): number {
  if (!error.includes('media_download_failed')) return 0;
  let dropped = 0;
  for (const match of error.matchAll(/messages\.(\d+)\.content\.(\d+)(?:\.content\.(\d+))?/g)) {
    const message = messages[Number(match[1])];
    if (!message || !Array.isArray(message.content)) continue;
    let blocks = message.content as Block[];
    let index = Number(match[2]);
    if (match[3] !== undefined) {
      const parent = blocks[index];
      if (!parent || !Array.isArray(parent.content)) continue;
      blocks = parent.content as Block[];
      index = Number(match[3]);
    }
    if (blocks[index]?.type !== 'image') continue;
    blocks[index] = { type: 'text', text: IMAGE_LEFT_OUT } as Block;
    dropped++;
  }
  return dropped;
}
