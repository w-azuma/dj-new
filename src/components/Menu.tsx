// ステージ右上のツールバー用の、小さなドロップダウンメニュー。
// 外側をクリックするか Esc で閉じる。中のボタンを押したら閉じる（closeOnClick=false のときは開いたまま）。
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

export default function Menu({ label, title, children, closeOnClick = true, badge }: {
  label: ReactNode; title?: string; children: ReactNode; closeOnClick?: boolean; badge?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); e.stopPropagation(); } };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); };
  }, [open]);

  return (
    <div className="menu" ref={box}>
      <button aria-haspopup="true" aria-expanded={open} aria-controls={id} title={title}
        className={(open ? "active " : "") + (badge ? "badge" : "")} onClick={() => setOpen((v) => !v)}>
        {label} <span className="caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id={id} className="menu-pop" role="menu"
          onClick={(e) => { if (closeOnClick && (e.target as HTMLElement).closest("button")) setOpen(false); }}>
          {children}
        </div>
      )}
    </div>
  );
}
