import type { AiScope } from '../types';
import { blogScope } from './blog';
import { facebookScope } from './facebook';
import { menuScope } from './menu';

/** Scopes the admin can pick in the assistant. Each narrows the tools and knowledge sent. */
export const AI_SCOPES: AiScope[] = [menuScope, blogScope, facebookScope];

export function findScope(id: string | null | undefined): AiScope | undefined {
  return AI_SCOPES.find((scope) => scope.id === id);
}
