interface SharedMenuVideoBackgroundProps {
  videoSrc: string;
  posterSrc: string;
}

export function SharedMenuVideoBackground({
  videoSrc,
  posterSrc
}: SharedMenuVideoBackgroundProps) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 bg-cover bg-center bg-no-repeat"
      style={{ backgroundImage: `url(${posterSrc})` }}
    >
      <video
        autoPlay
        muted
        loop
        playsInline
        preload="auto"
        poster={posterSrc}
        disablePictureInPicture
        tabIndex={-1}
        className="h-full w-full object-cover motion-reduce:hidden"
      >
        <source src={videoSrc} type="video/mp4" />
      </video>
    </div>
  );
}
