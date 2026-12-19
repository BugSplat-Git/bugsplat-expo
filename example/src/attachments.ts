import { type BugSplatAttachment } from '@bugsplat/expo';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import type { PickedFile } from './attachments.types';

/**
 * Native attachment helpers. The web build uses `attachments.web.ts`.
 */

/** Open the native document picker. Resolves to `null` if the user cancels. */
export async function pickFile(): Promise<PickedFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  return {
    name: asset.name,
    size: asset.size,
    mimeType: asset.mimeType,
    attachment: {
      filename: asset.name,
      data: { uri: asset.uri, type: asset.mimeType },
    },
  };
}

// The native SDKs keep the attachment paths of the last few sessions; on iOS a
// crashed session's report is built on the next launch from its saved paths.
const KEPT_SESSION_LOGS = 5;

/**
 * Write a small log file for this launch and return its `file://` URI, to be
 * attached to native crash reports with `addAttachment()`.
 *
 * Each launch gets its own file, so a report for a crashed session sent on the
 * next launch still carries that session's log rather than the new one.
 */
export function writeSessionLog(text: string): string | null {
  try {
    const dir = new Directory(Paths.document, 'session-logs');
    dir.create({ idempotent: true });
    const file = new File(dir, `session-${Date.now()}.log`);
    file.writeSync(text);
    const older = dir
      .list()
      .filter((entry): entry is File => entry instanceof File && entry.uri !== file.uri)
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(KEPT_SESSION_LOGS - 1);
    for (const old of older) old.delete();
    return file.uri;
  } catch (e) {
    console.warn('[BugSplat] failed to write session log:', e);
    return null;
  }
}

/** Build a BugSplat attachment from in-memory log text. */
export function buildLogAttachment(filename: string, text: string): BugSplatAttachment {
  return { filename, data: new TextEncoder().encode(text) };
}
