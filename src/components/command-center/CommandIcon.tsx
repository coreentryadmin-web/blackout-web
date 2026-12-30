/** Command Center mark: a hollow and a filled candle with a chat tail. */
export function CommandIcon({ size = 32 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" stroke="#dcb95a" strokeWidth="2" strokeLinejoin="round" aria-hidden>
      <path d="M4 5h24v17H15l-6 5v-5H4Z" />
      <path d="M12 9v9M20 9v9" />
      <path d="M10.5 11.5h3v4h-3Z" fill="#0b0a07" />
      <path d="M18.5 10.5h3v5h-3Z" fill="#dcb95a" />
    </svg>
  );
}
