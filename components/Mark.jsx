export const PRODUCT_NAME = "约室";

export default function Mark({ size = 28 }) {
  return (
    <svg
      className="mark"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M3 3h26v26H3zM16 3v26M3 16h26"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
      />
      <rect x="5.5" y="5.5" width="8.5" height="8.5" fill="var(--accent)" />
    </svg>
  );
}
