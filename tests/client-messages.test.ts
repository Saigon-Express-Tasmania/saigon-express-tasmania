/**
 * Translations sent to the browser (no network, no database).
 *
 * The root layout sends only the shared message namespaces; a page whose view
 * reads a page namespace (`PAGE_MESSAGE_NAMESPACES`) must send it itself with
 * `<PageMessages>` or `createPage(View, { messages })`. A page that forgets
 * shows the message key instead of its text, so this test follows each page's
 * imports and checks that every page namespace they read is sent.
 *
 * Run with `npm run test:seo`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  PAGE_MESSAGE_NAMESPACES,
  pickPageMessages,
  sharedClientMessages,
} from '@/i18n/client-messages';
import en from '../messages/en.json';
import vi from '../messages/vi.json';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const PAGE_NAMESPACES = new Set<string>(PAGE_MESSAGE_NAMESPACES);
const EXTENSIONS = ['.tsx', '.ts', '/index.tsx', '/index.ts'];

function resolveImport(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = path.join(SRC, specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.join(path.dirname(fromFile), specifier);
  else return null;

  for (const extension of ['', ...EXTENSIONS]) {
    const candidate = base + extension;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const sources = new Map<string, string>();
function read(file: string): string {
  let source = sources.get(file);
  if (source === undefined) {
    source = fs.readFileSync(file, 'utf8');
    sources.set(file, source);
  }
  return source;
}

/** Every source file a file pulls in, through static and dynamic imports. */
function reachableFiles(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = read(file);
    const specifiers = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
      ...source.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
    ].map((match) => match[1]);
    for (const specifier of specifiers) {
      const resolved = resolveImport(file, specifier);
      if (resolved && /\.tsx?$/.test(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

/**
 * Namespaces read in the browser: `useTranslations("X")` and
 * `useTranslations("X.part")` both read "X" (server code uses
 * `getTranslations`).
 */
function clientNamespaces(files: Iterable<string>): Set<string> {
  const namespaces = new Set<string>();
  for (const file of files) {
    for (const match of read(file).matchAll(
      /useTranslations\(\s*["']([A-Za-z]+)(?:\.[A-Za-z.]+)?["']/g,
    )) {
      namespaces.add(match[1]);
    }
  }
  return namespaces;
}

/** Namespaces a page file sends: `namespaces={[...]}` and `messages: [...]`. */
function sentNamespaces(pageFile: string): Set<string> {
  const sent = new Set<string>();
  const lists = [
    ...read(pageFile).matchAll(/namespaces=\{\[([^\]]*)\]\}/g),
    ...read(pageFile).matchAll(/messages:\s*\[([^\]]*)\]/g),
  ];
  for (const list of lists) {
    for (const name of list[1].matchAll(/["']([A-Za-z]+)["']/g)) sent.add(name[1]);
  }
  return sent;
}

function pageFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return pageFiles(full);
    return /^(page|not-found|error)\.tsx$/.test(entry.name) ? [full] : [];
  });
}

const APP = path.join(SRC, 'app', '[locale]');
const relative = (file: string) => path.relative(SRC, file).replaceAll('\\', '/');

describe('messages sent to the browser', () => {
  it('each page sends the page namespaces its components read', () => {
    const missing: string[] = [];
    for (const page of pageFiles(APP)) {
      const needed = [...clientNamespaces(reachableFiles(page))].filter((name) =>
        PAGE_NAMESPACES.has(name),
      );
      const sent = sentNamespaces(page);
      for (const name of needed) {
        if (!sent.has(name)) missing.push(`${relative(page)} reads "${name}" but does not send it`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('the shared parts of the site (layouts) read no page namespace', () => {
    const layouts = fs
      .readdirSync(APP, { recursive: true })
      .map((name) => path.join(APP, String(name)))
      .filter((file) => path.basename(file) === 'layout.tsx');
    expect(layouts.length).toBeGreaterThan(0);

    const used = [...clientNamespaces(layouts.flatMap((layout) => [...reachableFiles(layout)]))];
    expect(used.filter((name) => PAGE_NAMESPACES.has(name))).toEqual([]);
  });

  it('every namespace read in the browser is either shared or a page namespace', () => {
    const all = fs
      .readdirSync(SRC, { recursive: true })
      .map((name) => path.join(SRC, String(name)))
      .filter((file) => /\.tsx?$/.test(file));
    const shared = sharedClientMessages(en);
    for (const name of clientNamespaces(all)) {
      expect(name in shared || PAGE_NAMESPACES.has(name), `namespace "${name}"`).toBe(true);
    }
  });

  it('page namespaces exist in both languages and are left out of the shared set', () => {
    for (const messages of [en, vi]) {
      const shared = sharedClientMessages(messages);
      const picked = pickPageMessages(messages, PAGE_MESSAGE_NAMESPACES);
      for (const name of PAGE_MESSAGE_NAMESPACES) {
        expect(name in messages, `messages has "${name}"`).toBe(true);
        expect(name in shared).toBe(false);
        expect(picked[name]).toBe((messages as Record<string, unknown>)[name]);
      }
      expect('Metadata' in shared).toBe(false);
      // The header and footer read these parts of `Home`.
      expect(Object.keys(shared.Home as object).sort()).toEqual(['footer', 'portals']);
    }
  });

  it('the header and footer only read the parts of Home that are sent', () => {
    for (const file of ['components/MainHeader.tsx', 'components/MainFooter.tsx']) {
      const source = read(path.join(SRC, file));
      const keys = [...source.matchAll(/[^A-Za-z]t\(\s*[`"']([a-zA-Z]+)[.`"']/g)].map(
        (match) => match[1],
      );
      expect(keys.length, file).toBeGreaterThan(0);
      expect(keys.filter((key) => key !== 'footer' && key !== 'portals'), file).toEqual([]);
    }
  });
});
