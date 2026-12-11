/**
 * What the Facebook scope remembers within one chat: the images it made (so a draft can name
 * them by id) and whether the admin asked for promotions. Kept in memory: a reloaded chat makes
 * its images again.
 */
import type { Corner, Shape } from './checks';
import type { PostImage } from './images';

export type MadeImage = {
  id: string;
  image: PostImage;
  kind: 'drawn' | 'photo';
  topic: string;
  /** How many tries this image slot took, this one included. */
  tries: number;
  problems: string[];
  remarks: string[];
  /** The words the check read in the image. */
  words: string;
  imageWords: string[];
  imageBrief: string;
  corner: Corner;
  shape: Shape;
  productIds: number[];
  dishPictures: string[];
  stylePictures: string[];
  model: string;
  usd: number;
};

type ChatState = { images: Map<string, MadeImage>; counter: number; promotions: boolean };

const chats = new Map<string, ChatState>();

function chat(conversationId: string): ChatState {
  let state = chats.get(conversationId);
  if (!state) {
    state = { images: new Map(), counter: 0, promotions: false };
    chats.set(conversationId, state);
  }
  return state;
}

export function rememberImage(conversationId: string, image: Omit<MadeImage, 'id'>): MadeImage {
  const state = chat(conversationId);
  state.counter += 1;
  const made = { ...image, id: `img-${state.counter}` };
  state.images.set(made.id, made);
  return made;
}

export function madeImage(conversationId: string, id: string): MadeImage | undefined {
  return chat(conversationId).images.get(id);
}

export function allowPromotions(conversationId: string): void {
  chat(conversationId).promotions = true;
}

export function promotionsAllowed(conversationId: string): boolean {
  return chat(conversationId).promotions;
}
