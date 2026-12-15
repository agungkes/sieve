import { ItemList } from "@/components/item-list";
import { Link } from "@/components/link";
import { buttonVariants } from "@/components/ui/button";
import type { Project } from "@/lib/api";

export const ProjectList = ({ projects }: { projects: Project[] }) => (
  <ItemList>
    {projects.map((p) => (
      <li key={p.id}>
        <Link className={buttonVariants({ variant: "link", size: "inline" })} href={`/projects/${encodeURIComponent(p.slug)}/overview`}>
          {p.name}
        </Link>
        <p className="text-muted-foreground">
          <code>{p.slug}</code> · you are {p.role}
        </p>
      </li>
    ))}
  </ItemList>
);
