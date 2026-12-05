import type { ButtonHTMLAttributes, ReactNode } from "react";
import { PixelIcon, type PixelIconName } from "./PixelIcon";

// Full class names so Tailwind can see them.
const TONE = { go: "rt-go", blue: "rt-blue", red: "rt-red" } as const;

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

/** Beige bevelled window button. `go` makes it the green primary. */
export function Button({
  variant = "default",
  className = "",
  type = "button",
  ...props
}: ButtonProps & { variant?: "default" | "go" }) {
  return (
    <button
      type={type}
      className={`rt-btn rt-press ${variant === "go" ? "rt-btn-go" : ""} ${className}`}
      {...props}
    />
  );
}

/** Square icon button: green arrow (go), blue "?" (blue) or red (red). */
export function SquareButton({
  icon,
  tone = "go",
  label,
  className = "",
  type = "button",
  ...props
}: ButtonProps & { icon: PixelIconName; tone?: "go" | "blue" | "red"; label: string }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`rt-square rt-press ${TONE[tone]} ${className}`}
      {...props}
    >
      <PixelIcon name={icon} size={20} />
    </button>
  );
}

/** Text button for the dark bars: Back / Next / Leave, with a square icon. */
export function NavButton({
  icon,
  tone = "go",
  iconSide = "right",
  children,
  className = "",
  type = "button",
  ...props
}: ButtonProps & {
  icon: PixelIconName;
  tone?: "go" | "blue" | "red";
  iconSide?: "left" | "right";
  children: ReactNode;
}) {
  const square = (
    <span aria-hidden className={`rt-square ${TONE[tone]} h-9! w-9!`}>
      <PixelIcon name={icon} size={18} />
    </span>
  );
  return (
    <button type={type} className={`rt-nav rt-press ${className}`} {...props}>
      {iconSide === "left" ? square : null}
      <span>{children}</span>
      {iconSide === "right" ? square : null}
    </button>
  );
}
