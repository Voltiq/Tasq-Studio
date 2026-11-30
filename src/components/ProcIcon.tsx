import { useEffect, useState } from "react";
import { AppWindow, Cog, Box } from "lucide-react";
import { iconFor, onIcons } from "../lib/icons";

/** A program's own icon, or a plain one while it loads or when it has none. */
export function ProcIcon({ path, kind }: { path: string; kind?: "app" | "windows" | "background" }) {
  const [, redraw] = useState(0);
  const icon = iconFor(path);
  useEffect(() => (icon === undefined ? onIcons(() => redraw((n) => n + 1)) : undefined), [icon]);
  if (icon) return <img className="proc-icon" src={icon} alt="" width={16} height={16} draggable={false} />;
  const Fallback = kind === "windows" ? Cog : kind === "app" ? AppWindow : Box;
  return <Fallback className="proc-icon is-fallback" size={16} aria-hidden="true" />;
}
