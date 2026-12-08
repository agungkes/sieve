import { Link } from "@/components/link";
import { Page } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";

export default function NotFoundPage() {
  return (
    <Page narrow>
      <h1>Page not found</h1>
      <p className="wrap-anywhere">There is nothing at {location.pathname}.</p>
      <Link className={buttonVariants({ variant: "link", size: "inline" })} href="/">
        Go to your projects
      </Link>
    </Page>
  );
}
