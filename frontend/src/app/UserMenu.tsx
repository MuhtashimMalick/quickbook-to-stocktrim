import { ICON_SIZE } from "../lib/icons";
import { ChevronDown, LogOut, User } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../features/auth/AuthProvider";

export function UserMenu() {
  const { state, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (state.status !== "authenticated") return null;
  return (
    <div ref={root} className="relative">
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-control cursor-pointer items-center gap-2 rounded-sm px-2 font-medium text-ink-muted motion-safe:transition-colors hover:bg-subtle hover:text-ink"
      >
        <User size={ICON_SIZE} aria-hidden="true" />
        <span className="max-sm:sr-only">{state.username}</span>
        <ChevronDown size={ICON_SIZE} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 min-w-40 rounded-md border border-line bg-surface p-1 shadow-overlay">
          <button type="button" onClick={() => void logout()} className="flex h-control w-full cursor-pointer items-center gap-2 rounded-sm px-3 text-left hover:bg-subtle">
            <LogOut size={ICON_SIZE} aria-hidden="true" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
