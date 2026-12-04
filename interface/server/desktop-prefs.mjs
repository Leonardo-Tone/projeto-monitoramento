import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { writeAtomicJson } from './storage.mjs';

const filename = 'desktop-prefs.json';
const keys = ['launchAtLogin', 'startMinimized', 'autoStartMonitoring'];
const pendingWrites = new Map();

export function normalizeDesktopPrefs(input) {
  return Object.fromEntries(keys.map(key => [key, input?.[key] === true]));
}

export async function loadDesktopPrefs(dataDirectory) {
  try {
    const raw = await readFile(join(dataDirectory, filename), 'utf8');
    return normalizeDesktopPrefs(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) {
      return normalizeDesktopPrefs();
    }
    throw error;
  }
}

export async function saveDesktopPrefs(dataDirectory, partial) {
  const directory = resolve(dataDirectory);
  const previous = pendingWrites.get(directory) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    const current = await loadDesktopPrefs(directory);
    const prefs = normalizeDesktopPrefs({ ...current, ...partial });
    await mkdir(directory, { recursive: true });
    await writeAtomicJson(directory, filename, JSON.stringify(prefs, null, 2));
    return prefs;
  });
  pendingWrites.set(directory, write);
  try {
    return await write;
  } finally {
    if (pendingWrites.get(directory) === write) pendingWrites.delete(directory);
  }
}
