/* eslint-disable react-refresh/only-export-components */
import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";

interface RootProps extends HTMLAttributes<HTMLElement> { backgroundImage: string; children: ReactNode }
function Root({ backgroundImage, className, style, children, ...rest }: RootProps) {
  const mergedStyle: CSSProperties = { ...style, backgroundImage: "url(" + backgroundImage + ")" };
  return <main className={cn("battle-screen", className)} style={mergedStyle} {...rest}>{children}</main>;
}
interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  iconSrc: string;
  selected?: boolean;
  pending?: boolean;
  unavailable?: boolean;
  closed?: boolean;
  energyCost?: number;
  shortcut?: string;
}
function ActionButton({ iconSrc, selected = false, pending = false, unavailable = false, closed = false, energyCost = 0, shortcut, className, ...rest }: ActionButtonProps) {
  const state = selected ? pending ? "pending" : "selected" : unavailable ? "unavailable" : closed ? "closed" : "available";
  return (
    <button type="button" className={cn("action-button", className)} data-state={state} aria-pressed={selected} {...rest}>
      <img src={iconSrc} alt="" draggable={false} />
      {selected ? <span className="action-confirmed" aria-hidden="true">{pending ? "·" : "✓"}</span> : null}
      <span className="action-cost" aria-hidden="true">{energyCost === 0 ? (rest["aria-label"] === "기" ? "+1" : "0") : energyCost}</span>
      {shortcut ? <kbd aria-hidden="true">{shortcut}</kbd> : null}
    </button>
  );
}
function RoundIntroOverlay({ label, className, ...rest }: HTMLAttributes<HTMLElement> & { label: string }) {
  return <section className={cn("round-overlay", className)} {...rest}><div className="scroll-panel round-banner"><strong>{label}</strong></div></section>;
}
export const BattleFrame = Object.assign(Root, { ActionButton, RoundIntroOverlay });
