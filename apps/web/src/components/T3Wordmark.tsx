import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
      <path fill="currentColor" d="M2 1h18v4H9v21H2z" />
      <path fill="currentColor" fillRule="evenodd" d="M12 8h18v23H12zm4 5 11 5-5 1-2 6z" />
    </svg>
  );
}
