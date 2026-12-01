import { useEffect, useRef } from "react";

export function LeaveDialog({ online, onCancel, onLeave }: { online: boolean; onCancel: () => void; onLeave: () => void }) {
  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      if (event.key !== "Tab") return;
      const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>("button");
      if (!buttons?.length) return;
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", handleKey);
    return () => { document.removeEventListener("keydown", handleKey); if (previous?.isConnected) previous.focus(); };
  }, [onCancel]);
  return <div className="connection-overlay" onClick={event => { if (event.target === event.currentTarget) onCancel(); }}>
    <section ref={dialog} className="scroll-panel" role="alertdialog" aria-modal="true" aria-labelledby="leave-title">
      <h2 id="leave-title">대전을 나갈까요?</h2>
      {online && <p>기권으로 처리돼요.</p>}
      <button className="game-button" onClick={onCancel}>계속하기</button>
      <button className="game-button game-button--secondary" onClick={onLeave}>나가기</button>
    </section>
  </div>;
}
