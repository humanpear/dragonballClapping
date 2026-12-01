interface BgmToggleProps {
  enabled: boolean;
  onToggle: () => void;
}

export function BgmToggle({ enabled, onToggle }: BgmToggleProps) {
  const label = enabled ? "배경음악 끄기" : "배경음악 켜기";

  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={enabled}
      title={label}
      onClick={onToggle}
      className="fixed z-30 grid size-11 cursor-pointer place-items-center rounded-full border border-white/30 bg-slate-950/70 text-white transition-[background-color,transform] duration-150 hover:bg-slate-950/85 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent motion-reduce:transform-none motion-reduce:transition-colors"
      style={{
        top: "calc(env(safe-area-inset-top, 0px) + 12px)",
        right: "calc(env(safe-area-inset-right, 0px) + 12px)"
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-[22px]"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" />
        {enabled ? (
          <>
            <path d="M15 9.5a4 4 0 0 1 0 5" />
            <path d="M17.8 6.8a7.5 7.5 0 0 1 0 10.4" />
          </>
        ) : (
          <>
            <path d="m15 10 5 5" />
            <path d="m20 10-5 5" />
          </>
        )}
      </svg>
    </button>
  );
}
