import type { BugSplat } from '@bugsplat/react';
import type { BugSplatAttachment } from './BugsplatExpo.types';
import { BREADCRUMBS_FILE, readBreadcrumbs } from './breadcrumbs';
import { REPLAY_FILE } from './replay';

type ToAttachment = (filename: string, bytes: Uint8Array) => BugSplatAttachment;

/**
 * Adds the replay and the breadcrumbs to every report the client posts: from `post()`, the global
 * handlers and `ErrorBoundary`. Feedback carries the breadcrumbs only, as in the other BugSplat
 * SDKs.
 */
export function attachRecordings(
  client: BugSplat,
  toAttachment: ToAttachment,
  readReplay?: () => Promise<Uint8Array | null>
): void {
  const withFiles = <T extends { attachments?: BugSplatAttachment[] }>(
    options: T | undefined,
    files: [filename: string, bytes: Uint8Array | null | undefined][]
  ): T | undefined => {
    const added = files.flatMap(([filename, bytes]) => (bytes ? [toAttachment(filename, bytes)] : []));
    return added.length === 0
      ? options
      : ({ ...options, attachments: [...(options?.attachments ?? []), ...added] } as T);
  };

  const post = client.post.bind(client);
  client.post = async (error, options) => {
    const breadcrumbs = readBreadcrumbs();
    const replay = await readReplay?.();
    return post(error, withFiles(options, [[REPLAY_FILE, replay], [BREADCRUMBS_FILE, breadcrumbs]]));
  };
  const postFeedback = client.postFeedback.bind(client);
  client.postFeedback = async (group, options) =>
    postFeedback(group, withFiles(options, [[BREADCRUMBS_FILE, readBreadcrumbs()]]));
}
