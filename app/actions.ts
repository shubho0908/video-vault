"use server";

import { revalidatePath, updateTag } from "next/cache";
import { z } from "zod";

import {
  entryTag,
  ownerEntriesTag,
  ownerPlaylistsTag,
  playlistTag,
} from "@/lib/cache-tags";

import { createSignedImageKitUrl, removeImageKitAsset } from "@/lib/imagekit";
import {
  addEntryImage,
  createEntry,
  deleteEntry,
  deleteEntryImage,
  imageInputSchema,
  updateEntry,
  entryInputSchema,
  createPlaylist,
  deletePlaylist,
  placeEntry,
  renamePlaylist,
  playlistInputSchema,
  updatePlaylist,
} from "@/lib/journal";
import { requireOwner } from "@/lib/session";

type ActionResult =
  { ok: true; id?: string; signedUrl?: string } | { ok: false; error: string };

const GENERIC_ERROR = "Something went wrong. Please try again.";

// Show validation and domain errors verbatim, but never leak SQL or driver details to the client.
function messageFromError(error: unknown) {
  if (error instanceof z.ZodError)
    return error.issues[0]?.message ?? GENERIC_ERROR;
  if (!(error instanceof Error)) return GENERIC_ERROR;
  const internal =
    "cause" in error || "code" in error || /^Failed query/i.test(error.message);
  if (internal) {
    console.error(error);
    return GENERIC_ERROR;
  }
  return error.message;
}

const folderIdSchema = z.string().uuid().nullish();

// `folderId` only applies when creating: it files the new entry into that folder atomically.
export async function saveEntryAction(
  entryId: string | null,
  input: unknown,
  folderId?: string | null
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    const values = entryInputSchema.parse(input);
    const folder = entryId ? null : (folderIdSchema.parse(folderId) ?? null);
    const entry = entryId
      ? await updateEntry(session.user.id, entryId, values)
      : await createEntry(session.user.id, values, folder);
    updateTag(ownerEntriesTag(session.user.id));
    updateTag(ownerPlaylistsTag(session.user.id));
    if (folder) {
      updateTag(playlistTag(session.user.id, folder));
      revalidatePath(`/playlists/${folder}`);
    }
    updateTag(entryTag(session.user.id, entry.id));
    revalidatePath("/dashboard");
    revalidatePath(`/entries/${entry.id}`);
    revalidatePath(`/entries/${entry.id}/edit`);
    return { ok: true, id: entry.id };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function deleteEntryAction(
  entryId: string
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    const images = await deleteEntry(session.user.id, entryId);
    await Promise.all(
      images.map(image =>
        removeImageKitAsset(image.fileId).catch(() => undefined)
      )
    );
    updateTag(ownerEntriesTag(session.user.id));
    updateTag(ownerPlaylistsTag(session.user.id));
    updateTag(entryTag(session.user.id, entryId));
    revalidatePath("/dashboard");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function attachImageAction(input: unknown): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    const values = imageInputSchema.parse(input);
    const image = await addEntryImage(session.user.id, values);
    updateTag(entryTag(session.user.id, image.entryId));
    revalidatePath(`/entries/${image.entryId}`);
    revalidatePath(`/entries/${image.entryId}/edit`);
    return {
      ok: true,
      id: image.id,
      signedUrl: createSignedImageKitUrl(image.filePath),
    };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function deleteEntryImageAction(
  imageId: string
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    const image = await deleteEntryImage(session.user.id, imageId);
    await removeImageKitAsset(image.fileId).catch(() => undefined);
    updateTag(entryTag(session.user.id, image.entryId));
    revalidatePath(`/entries/${image.entryId}`);
    revalidatePath(`/entries/${image.entryId}/edit`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function savePlaylistAction(
  playlistId: string | null,
  input: unknown
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    const values = playlistInputSchema.parse(input);
    const playlist = playlistId
      ? await updatePlaylist(session.user.id, playlistId, values)
      : await createPlaylist(session.user.id, values);
    updateTag(ownerPlaylistsTag(session.user.id));
    updateTag(playlistTag(session.user.id, playlist.id));
    revalidatePath("/dashboard");
    revalidatePath(`/playlists/${playlist.id}`);
    return { ok: true, id: playlist.id };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function deletePlaylistAction(
  playlistId: string
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    await deletePlaylist(session.user.id, playlistId);
    updateTag(ownerPlaylistsTag(session.user.id));
    updateTag(playlistTag(session.user.id, playlistId));
    revalidatePath("/dashboard");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}


export async function createFolderAction(name: string): Promise<ActionResult> {
  return savePlaylistAction(null, { name });
}

export async function renameFolderAction(
  playlistId: string,
  name: string
): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    await renamePlaylist(session.user.id, playlistId, name);
    updateTag(ownerPlaylistsTag(session.user.id));
    updateTag(playlistTag(session.user.id, playlistId));
    revalidatePath("/dashboard");
    return { ok: true, id: playlistId };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}

export async function placeEntryAction(input: {
  entryId: string;
  fromIds: string[];
  toId: string | null;
}): Promise<ActionResult> {
  try {
    const session = await requireOwner({ fresh: true });
    await placeEntry(session.user.id, input);
    for (const id of [...(input.fromIds ?? []), input.toId])
      if (id) updateTag(playlistTag(session.user.id, id));
    updateTag(ownerPlaylistsTag(session.user.id));
    revalidatePath("/dashboard");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: messageFromError(error) };
  }
}
