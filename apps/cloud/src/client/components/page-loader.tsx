import { Component, type ComponentType, lazy, type ReactNode, Suspense } from "react";
import { Page } from "@/components/page";
import { Failure, Loading } from "@/components/status";
import { ApiError } from "@/lib/api";

const RELOADED = "sieve.chunk-reload";

/**
 * A page loaded on first visit. After a deploy, an open tab still asks for the old chunk names, which no longer
 * exist; that failure reloads the page once to pick up the new build.
 */
export function lazyPage(load: () => Promise<{ default: ComponentType<any> }>): ComponentType<any> {
  return lazy(() =>
    load().then(
      (mod) => {
        sessionStorage.removeItem(RELOADED);
        return mod;
      },
      (error: unknown) => {
        if (!sessionStorage.getItem(RELOADED)) {
          sessionStorage.setItem(RELOADED, "1");
          location.reload();
          return new Promise<never>(() => {});
        }
        throw error;
      },
    ),
  );
}

class PageError extends Component<{ children: ReactNode; frame: (node: ReactNode) => ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    const message = "This page could not be loaded. Check your connection, or reload to get the latest version of the console.";
    return this.props.frame(<Failure error={new ApiError(0, message)} onRetry={() => location.reload()} />);
  }
}

/**
 * Loading state while a page's code arrives, and a reload prompt if it cannot. `standalone` pages (outside the app
 * shell) bring their own frame once loaded, so only these placeholders get the narrow page frame.
 */
export function PageLoader({ children, standalone = false }: { children: ReactNode; standalone?: boolean }) {
  const frame = (node: ReactNode) => (standalone ? <Page narrow>{node}</Page> : node);
  return (
    <PageError frame={frame}>
      <Suspense fallback={frame(<Loading what="the page" />)}>{children}</Suspense>
    </PageError>
  );
}
