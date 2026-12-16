import { EntryScreen } from "@/components/finder/entry-screen";

export default async function NewEntryPage({
  searchParams,
}: {
  searchParams: Promise<{ folder?: string | string[] }>;
}) {
  const { folder } = await searchParams;
  return <EntryScreen mode="new" standalone folderId={Array.isArray(folder) ? folder[0] : folder} />;
}
