/* eslint-disable react-refresh/only-export-components */
import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../utils/cn";

interface SceneRootProps extends HTMLAttributes<HTMLElement> {
  backgroundImage?: string;
  children: ReactNode;
}
function Root({ backgroundImage, className, style, children, ...rest }: SceneRootProps) {
  const mergedStyle: CSSProperties = { ...style, backgroundImage: backgroundImage ? "url(" + backgroundImage + ")" : undefined };
  return <main className={cn("scene-shell", className)} style={mergedStyle} {...rest}>{children}</main>;
}
function Panel({ className, children, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={cn("scene-panel", className)} {...rest}>{children}</section>;
}
interface ImageButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  imageSrc: string;
  label: string;
  imageClassName?: string;
}
function ImageButton({ imageSrc, label, className, imageClassName, ...rest }: ImageButtonProps) {
  return (
    <button type="button" aria-label={label} className={cn("image-button", className)} {...rest}>
      <img src={imageSrc} alt="" className={imageClassName} draggable={false} />
    </button>
  );
}
export const SceneShell = Object.assign(Root, { Panel, ImageButton });
