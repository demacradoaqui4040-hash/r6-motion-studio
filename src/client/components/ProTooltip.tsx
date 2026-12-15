import { type ReactNode, useEffect, useRef, useState } from "react";

export function ProTooltip({
  label,
  shortcut,
  description,
  side = "bottom",
  align = "center",
  children,
}: {
  label: string;
  shortcut?: string;
  description?: string;
  side?: "top" | "bottom";
  align?: "center" | "left" | "right";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const show = () => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setOpen(true), 160);
  };
  const hide = () => {
    window.clearTimeout(timerRef.current);
    setOpen(false);
  };

  const alignClass =
    align === "left"
      ? "left-0"
      : align === "right"
        ? "right-0"
        : "left-1/2 -translate-x-1/2";

  return (
    <div
      className="relative inline-flex"
      onMouseEnter={show}
      onMouseLeave={hide}
      onPointerDown={hide}
    >
      {children}
      {open && (
        <div
          role="tooltip"
          className={`pointer-events-none absolute ${alignClass} ${
            side === "top" ? "bottom-full mb-2" : "top-full mt-2"
          } z-50 px-2.5 py-1.5 rounded-[10px] bg-[#18191C]/96 backdrop-blur-md border border-white/[0.12] shadow-[0_12px_32px_rgba(0,0,0,0.65)] min-w-[140px] max-w-[230px]`}
        >
          <div className="flex items-center justify-between gap-2 whitespace-nowrap">
            <span className="text-[11px] font-medium text-[#F2F3F5]">{label}</span>
            {shortcut && (
              <kbd className="px-1.5 py-0.5 rounded-[5px] bg-[#2D2F36] border border-white/[0.1] font-mono-tabular text-[9px] text-[#E0E2E8]">
                {shortcut}
              </kbd>
            )}
          </div>
          {description && (
            <div className="mt-0.5 text-[10px] leading-snug text-[#A0A4AE]">{description}</div>
          )}
        </div>
      )}
    </div>
  );
}
