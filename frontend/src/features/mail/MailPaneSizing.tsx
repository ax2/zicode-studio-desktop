import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../shared/i18n";

type Pane = "directory" | "columns" | "rows";
const storageKey = "studio.mail.paneSizes";
const rules = {
  directory: { min: 180, max: 384, initial: 272, step: 16, label: "Resize mailbox directory" },
  columns: { min: 30, max: 63, initial: 39, step: 3, label: "Resize message list width" },
  rows: { min: 28, max: 68, initial: 44, step: 3, label: "Resize message list height" },
} as const;
type Sizes = Record<Pane, number>;
const defaults: Sizes = { directory: rules.directory.initial, columns: rules.columns.initial, rows: rules.rows.initial };

function limit(pane: Pane, value: number) {
  const { min, max } = rules[pane];
  return Math.max(min, Math.min(max, Math.round(value)));
}

function restore(): Sizes {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const read = (pane: Pane) => Number.isFinite(stored?.[pane]) ? limit(pane, stored[pane]) : defaults[pane];
    return { directory: read("directory"), columns: read("columns"), rows: read("rows") };
  } catch { return defaults; }
}

const Context = createContext<{
  sizes: Sizes;
  update: (pane: Pane, value: number, save?: boolean) => void;
  reset: () => void;
} | null>(null);

export function MailPaneSizing({ children }: { children: ReactNode }) {
  const [sizes, setSizes] = useState(restore);
  const pending = useRef(sizes);
  function update(pane: Pane, value: number, save = true) {
    const bounded = limit(pane, value);
    const current = { ...pending.current, [pane]: bounded };
    pending.current = current;
    setSizes(current);
    if (save) {
      try { localStorage.setItem(storageKey, JSON.stringify({ ...restore(), [pane]: bounded })); } catch { /* Session value remains usable. */ }
    }
  }
  function reset() {
    pending.current = defaults;
    setSizes(defaults);
    try { localStorage.removeItem(storageKey); } catch { /* Session value remains usable. */ }
  }
  return <Context.Provider value={{ sizes, update, reset }}>{children}</Context.Provider>;
}

export function useMailPaneStyle(pane: Pane): CSSProperties | undefined {
  const sizing = useContext(Context);
  if (!sizing) return;
  const value = sizing.sizes[pane];
  const style = pane === "directory" ? { "--mail-directory-width": `${value}px` }
    : { "--mail-list-share": `${value}fr`, "--mail-reader-share": `${100 - value}fr` };
  return style as CSSProperties;
}

export function ResetMailPaneSizes() {
  const sizing = useContext(Context);
  if (!sizing) return null;
  const pristine = (Object.keys(defaults) as Pane[]).every(key => sizing.sizes[key] === defaults[key]);
  return <button className="ui-button ui-button--sm ui-button--secondary mail-pane-reset" type="button"
    aria-disabled={pristine} onClick={() => { if (!pristine) sizing.reset(); }}>{t("Reset mail pane sizes")}</button>;
}

export function MailSidebarDivider({ target, active }: { target?: HTMLElement; active: boolean }) {
  const sizing = useContext(Context);
  const sidebar = active ? target?.closest<HTMLElement>(".sidebar") : undefined;
  const value = sizing?.sizes.directory;
  useLayoutEffect(() => {
    if (value !== undefined) sidebar?.style.setProperty("--mail-directory-width", `${value}px`);
  }, [sidebar, value]);
  useLayoutEffect(() => () => { sidebar?.style.removeProperty("--mail-directory-width"); }, [sidebar]);
  return sidebar && sizing ? createPortal(<MailPaneDivider pane="directory" controls={target?.id}
    className="mail-sidebar-divider" />, sidebar) : null;
}

export function MailPaneDivider({ pane, controls, className = "" }: { pane: Pane; controls?: string; className?: string }) {
  const sizing = useContext(Context);
  const drag = useRef<{ pointer: number; position: number; first: number; scale: number }>(undefined);
  if (!sizing) return null;
  const rule = rules[pane];
  const value = sizing.sizes[pane];
  const horizontal = pane === "rows";
  const position = (event: { clientX: number; clientY: number }) => horizontal ? event.clientY : event.clientX;
  const cancelDrag = () => {
    const current = drag.current;
    if (current) sizing.update(pane, current.first, false);
    drag.current = undefined;
  };

  return <hr tabIndex={0} aria-orientation={horizontal ? "horizontal" : "vertical"} aria-label={t(rule.label)}
    aria-controls={controls} aria-valuemin={rule.min} aria-valuemax={rule.max} aria-valuenow={value}
    aria-valuetext={pane === "directory" ? `${value} px` : `${value}%`}
    className={`mail-pane-divider ${className}`}
    onKeyDown={event => {
      const rtl = !horizontal && getComputedStyle(event.currentTarget).direction === "rtl";
      const step = rtl ? -rule.step : rule.step;
      const increase = horizontal ? "ArrowDown" : "ArrowRight";
      const decrease = horizontal ? "ArrowUp" : "ArrowLeft";
      const next = event.key === "Home" ? rule.min : event.key === "End" ? rule.max : event.key === "Enter" ? rule.initial
        : event.key === increase ? value + step : event.key === decrease ? value - step : undefined;
      if (next === undefined || drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      sizing.update(pane, next);
    }}
    onDoubleClick={() => sizing.update(pane, rule.initial)}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      const own = event.currentTarget;
      const box = own.parentElement?.getBoundingClientRect();
      const length = box && (horizontal ? box.height : box.width);
      if (pane !== "directory" && !length) return;
      const rtl = !horizontal && getComputedStyle(own).direction === "rtl";
      const scale = (pane === "directory" ? 1 : 100 / (length ?? 1)) * (rtl ? -1 : 1);
      event.preventDefault();
      own.focus({ preventScroll: true });
      own.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, position: position(event), first: value, scale };
    }}
    onPointerMove={event => {
      const current = drag.current;
      if (!current || current.pointer !== event.pointerId) return;
      sizing.update(pane, current.first + (position(event) - current.position) * current.scale, false);
    }}
    onPointerUp={event => {
      const current = drag.current;
      if (!current || current.pointer !== event.pointerId) return;
      drag.current = undefined;
      const next = current.first + (position(event) - current.position) * current.scale;
      sizing.update(pane, next);
    }}
    onPointerCancel={event => { if (drag.current?.pointer === event.pointerId) cancelDrag(); }}
    onLostPointerCapture={cancelDrag} />;
}
