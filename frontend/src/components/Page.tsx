import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useNavigationType } from "react-router";
import { APP_NAME } from "../lib/app";
import { ICON_SIZE } from "../lib/icons";
import { useRouteEnter } from "../lib/motion";

interface Props {
  title: string;
  /** One short line under the title, only where the title alone is not enough. */
  purpose?: string;
  back?: { to: string; label: string };
  /** Controls beside the title (a view switch, for example). */
  actions?: ReactNode;
  children?: ReactNode;
}

/** One h1 per page and the route-enter motion on its children. After in-app navigation the h1 takes focus. */
export function Page({ title, purpose, back, actions, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const navigated = useNavigationType() !== "POP";
  useRouteEnter(ref);
  useEffect(() => {
    document.title = `${title} · ${APP_NAME}`;
  }, [title]);
  useEffect(() => {
    if (navigated) heading.current?.focus({ preventScroll: true });
  }, [navigated]);
  return (
    <div ref={ref} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {back && (
          <p className="-mb-1 basis-full">
            <Link to={back.to} className="inline-flex min-h-8 items-center gap-1 text-sm font-medium text-ink-muted hover:text-ink">
              <ArrowLeft size={ICON_SIZE} aria-hidden="true" />
              {back.label}
            </Link>
          </p>
        )}
        <h1 ref={heading} tabIndex={-1} className="text-title outline-none">
          {title}
        </h1>
        {actions}
        {purpose && <p className="-mt-1 basis-full text-ink-muted">{purpose}</p>}
      </div>
      {children}
    </div>
  );
}
