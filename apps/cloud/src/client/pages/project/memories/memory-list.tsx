import { ItemList } from "@/components/item-list";
import type { Memory } from "@/lib/api";
import { by, day } from "@/lib/format";

export function MemoryList({ memories }: { memories: Memory[] }) {
  return (
    <ItemList>
      {memories.map((m) => (
        <li key={m.key}>
          <p className="font-semibold">
            <code>{m.key}</code>
          </p>
          <p className="text-muted-foreground">
            Updated {day(m.updated_at)}
            {by(m.author)}
            {m.tags.length > 0 && <> · tags: {m.tags.join(", ")}</>}
          </p>
          <p className="whitespace-pre-wrap wrap-anywhere">{m.content}</p>
        </li>
      ))}
    </ItemList>
  );
}
