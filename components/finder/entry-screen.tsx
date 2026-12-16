import { notFound } from "next/navigation";
import { preconnect } from "react-dom";

import { createSignedImageKitUrl } from "@/lib/imagekit";
import { getEntryForOwner, getImagesForEntry, listFolders } from "@/lib/journal-cache";
import { requireOwner } from "@/lib/session";
import { EntryScene, type SceneMode } from "./entry-scene";

export async function EntryScreen({ mode, entryId, standalone, folderId }: { mode: SceneMode; entryId?: string; standalone: boolean; folderId?: string }) {
  preconnect("https://i.ytimg.com");
  preconnect("https://www.youtube-nocookie.com");
  const session = await requireOwner();
  if (!entryId) {
    // Only a folder this owner really has is offered; anything else falls back to the library root.
    const folder = folderId ? (await listFolders(session.user.id)).find(f => f.id === folderId) ?? null : null;
    return <EntryScene mode="new" images={[]} standalone={standalone} folder={folder} />;
  }
  const [entry, images] = await Promise.all([
    getEntryForOwner(session.user.id, entryId),
    getImagesForEntry(session.user.id, entryId),
  ]);
  if (!entry) notFound();
  const imageRefs = images.map(image => ({ ...image, signedUrl: createSignedImageKitUrl(image.filePath) }));
  return <EntryScene mode={mode} entry={entry} images={imageRefs} standalone={standalone} />;
}
