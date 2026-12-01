interface LandingScreenProps {
  onEnter: () => void;
}

export function LandingScreen({ onEnter }: LandingScreenProps) {
  return (
    <main className="min-h-svh bg-black text-white">
      <button
        type="button"
        onClick={onEnter}
        aria-label="화면을 눌러 시작"
        className="grid min-h-svh w-full cursor-pointer place-items-center border-0 bg-black p-6 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white"
      >
        <span className="landing-start-prompt text-center text-[clamp(1.25rem,4vw,2rem)] font-black tracking-[0.08em]">
          화면을 눌러 시작
        </span>
      </button>
    </main>
  );
}
