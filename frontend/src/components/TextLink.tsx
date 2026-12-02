import { Link, type LinkProps } from "react-router";

export function TextLink({ className = "", ...rest }: LinkProps) {
  return <Link className={`font-medium text-accent underline-offset-2 hover:text-accent-hover hover:underline ${className}`} {...rest} />;
}
